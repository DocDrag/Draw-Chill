package main

import (
	"encoding/binary"
	"sync"
	"testing"
	"time"
)

type binRecorder struct {
	mu     sync.Mutex
	frames [][]byte
}

func (b *binRecorder) reset() {
	b.mu.Lock()
	b.frames = nil
	b.mu.Unlock()
}

func (b *binRecorder) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.frames)
}

func newSyncTestClient(h *Hub) (*Client, *testRecorder, *binRecorder) {
	c, rec := newTestClient(h)
	brec := &binRecorder{}
	c.onSendBinary = func(data []byte) {
		brec.mu.Lock()
		brec.frames = append(brec.frames, data)
		brec.mu.Unlock()
	}
	return c, rec, brec
}

func makeStrokeBeginFrame(slot, layerID byte, seq uint16) []byte {
	buf := make([]byte, 17)
	buf[0] = OpStrokeBegin
	buf[1] = slot
	buf[2] = layerID
	buf[3] = 0 // brush
	buf[4] = 0 // round
	buf[5], buf[6], buf[7] = 0x11, 0x22, 0x33
	buf[8] = 255
	binary.LittleEndian.PutUint16(buf[9:11], 10)
	binary.LittleEndian.PutUint32(buf[11:15], 999)
	binary.LittleEndian.PutUint16(buf[15:17], seq)
	return buf
}

func makeStrokePointsFrame(slot byte, count byte) []byte {
	buf := make([]byte, 3+int(count)*5)
	buf[0] = OpStrokePoints
	buf[1] = slot
	buf[2] = count
	return buf
}

func makeLayerImageFrame(op, slot, layerID, mime byte, seq uint16, payload []byte) []byte {
	buf := make([]byte, 6+len(payload))
	buf[0] = op
	buf[1] = slot
	buf[2] = layerID
	buf[3] = mime
	binary.LittleEndian.PutUint16(buf[4:6], seq)
	copy(buf[6:], payload)
	return buf
}

func startDrawingRoom(t *testing.T, h *Hub) (code string, d1, d2, spec *Client, r1, r2, rs *testRecorder, b1, b2, bs *binRecorder) {
	t.Helper()
	d1, r1, b1 = newSyncTestClient(h)
	d2, r2, b2 = newSyncTestClient(h)
	spec, rs, bs = newSyncTestClient(h)

	h.CreateRoom(d1, "D1")
	code = r1.lastWelcome(t).RoomCode
	h.JoinRoom(d2, code, "D2", "")
	h.JoinRoom(spec, code, "Viewer", "")

	h.SelectRole(d1, RoleDrawer1)
	h.SelectRole(d2, RoleDrawer2)
	h.SetReady(d1, true)
	h.SetReady(d2, true)
	time.Sleep(180 * time.Millisecond)

	if r1.lastState(t).Phase != PhaseDrawing {
		t.Fatalf("expected drawing phase")
	}
	return
}

func lastCanvasMeta(t *testing.T, rec *testRecorder, slot int) CanvasMetaMsg {
	t.Helper()
	rec.mu.Lock()
	defer rec.mu.Unlock()
	for i := len(rec.msgs) - 1; i >= 0; i-- {
		if m, ok := rec.msgs[i].(CanvasMetaMsg); ok && m.Slot == slot {
			return m
		}
	}
	t.Fatalf("expected CanvasMetaMsg for slot %d", slot)
	return CanvasMetaMsg{}
}

func TestLayerOperationsAndGuards(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	_, d1, _, spec, r1, _, rs, _, _, _ := startDrawingRoom(t, h)

	// Spectator cannot modify layers.
	rs.reset()
	idx := 1
	h.LayerAdd(spec, IncomingMsg{LayerID: 2, InsertIndex: &idx, Name: "Hack"})
	if !rs.hasError(ErrForbidden) {
		t.Fatalf("expected %s for spectator layer_add", ErrForbidden)
	}

	// Cannot delete the last remaining layer.
	r1.reset()
	h.LayerDelete(d1, IncomingMsg{LayerID: 1})
	if !r1.hasError(ErrBadRequest) {
		t.Fatalf("expected %s deleting sole layer", ErrBadRequest)
	}

	// Add layer 2, update, reorder, merge, background.
	h.LayerAdd(d1, IncomingMsg{LayerID: 2, InsertIndex: &idx, Name: "เงา"})
	meta := lastCanvasMeta(t, rs, 0)
	if len(meta.Layers) != 2 || meta.Layers[1].ID != 2 || meta.Layers[1].Name != "เงา" {
		t.Fatalf("unexpected meta after add: %+v", meta)
	}

	vis := false
	op := 65
	al := true
	h.LayerUpdate(d1, IncomingMsg{LayerID: 2, Name: "แสงเงา", Visible: &vis, Opacity: &op, AlphaLock: &al})
	meta = lastCanvasMeta(t, rs, 0)
	if meta.Layers[1].Name != "แสงเงา" || meta.Layers[1].Visible || meta.Layers[1].Opacity != 65 || !meta.Layers[1].AlphaLock {
		t.Fatalf("unexpected meta after update: %+v", meta)
	}

	h.LayerReorder(d1, IncomingMsg{LayerIDs: []int{2, 1}})
	meta = lastCanvasMeta(t, rs, 0)
	if meta.Layers[0].ID != 2 || meta.Layers[1].ID != 1 {
		t.Fatalf("unexpected meta after reorder: %+v", meta)
	}

	h.SetBackground(d1, IncomingMsg{Color: "#dbeafe"})
	meta = lastCanvasMeta(t, rs, 0)
	if meta.BackgroundColor != "#DBEAFE" {
		t.Fatalf("expected uppercase background #DBEAFE, got %q", meta.BackgroundColor)
	}

	h.LayerMerge(d1, IncomingMsg{SourceID: 2, TargetID: 1})
	meta = lastCanvasMeta(t, rs, 0)
	if len(meta.Layers) != 1 || meta.Layers[0].ID != 1 {
		t.Fatalf("unexpected meta after merge: %+v", meta)
	}

	// Max layers guard.
	for id := 2; id <= MaxLayersPerCanvas; id++ {
		i := 0
		h.LayerAdd(d1, IncomingMsg{LayerID: id, InsertIndex: &i, Name: "L"})
	}
	r1.reset()
	i := 0
	h.LayerAdd(d1, IncomingMsg{LayerID: MaxLayersPerCanvas + 1, InsertIndex: &i, Name: "TooMany"})
	if !r1.hasError(ErrBadRequest) {
		t.Fatalf("expected %s when exceeding %d layers", ErrBadRequest, MaxLayersPerCanvas)
	}
}

func TestBinaryRelayPeekAndSpoofProtection(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	_, d1, d2, _, _, r2, _, _, b2, bs := startDrawingRoom(t, h)
	bs.reset()
	b2.reset()

	// Spoofed frame (drawer1 claiming slot 1) is dropped.
	h.HandleBinary(d1, makeStrokeBeginFrame(SlotDrawer2, 1, 1))
	if bs.count() != 0 {
		t.Fatalf("expected spoofed frame dropped")
	}

	// Valid stroke from drawer1 -> spectator receives; non-peeking drawer2 receives NOTHING.
	h.HandleBinary(d1, makeStrokeBeginFrame(SlotDrawer1, 1, 1))
	h.HandleBinary(d1, makeStrokePointsFrame(SlotDrawer1, 2))
	h.HandleBinary(d1, []byte{OpStrokeEnd, SlotDrawer1})

	if bs.count() != 3 {
		t.Fatalf("expected spectator to receive 3 frames, got %d", bs.count())
	}
	if b2.count() != 0 {
		t.Fatalf("expected non-peeking drawer2 to receive 0 frames, got %d", b2.count())
	}

	// drawer2 enables peek -> immediately gets slot 0 canvas_meta + 3 buffered stroke frames.
	r2.reset()
	h.SetPeek(d2, true)
	meta := lastCanvasMeta(t, r2, 0)
	if meta.Slot != 0 {
		t.Fatalf("expected slot 0 meta on peek")
	}
	if b2.count() != 3 {
		t.Fatalf("expected peeking drawer2 to receive 3 buffered frames, got %d", b2.count())
	}

	// Disabling peek stops live relay again.
	b2.reset()
	h.SetPeek(d2, false)
	h.HandleBinary(d1, makeStrokeBeginFrame(SlotDrawer1, 1, 2))
	if b2.count() != 0 {
		t.Fatalf("expected drawer2 to stop receiving frames after disabling peek, got %d", b2.count())
	}
}

func TestSnapshotPruningAndLateJoinAndDrawerRestore(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	code, d1, _, _, r1, _, _, _, _, bs := startDrawingRoom(t, h)
	d1Welcome := r1.lastWelcome(t)
	bs.reset()

	// Stroke seq 1 + stroke seq 2 happen.
	h.HandleBinary(d1, makeStrokeBeginFrame(SlotDrawer1, 1, 1))
	h.HandleBinary(d1, []byte{OpStrokeEnd, SlotDrawer1})
	h.HandleBinary(d1, makeStrokeBeginFrame(SlotDrawer1, 1, 2))
	h.HandleBinary(d1, []byte{OpStrokeEnd, SlotDrawer1})
	if bs.count() != 4 {
		t.Fatalf("expected 4 relayed frames, got %d", bs.count())
	}

	// Snapshot 0x10 covering up to seq 1 MUST NOT relay to existing spectators and MUST prune seq 1 only.
	bs.reset()
	h.HandleBinary(d1, makeLayerImageFrame(OpLayerSnapshot, SlotDrawer1, 1, 1, 1, []byte{1, 2, 3, 4}))
	if bs.count() != 0 {
		t.Fatalf("expected 0x10 snapshot NOT relayed to existing spectators, got %d", bs.count())
	}

	// Replace 0x11 MUST relay immediately to existing spectators.
	h.HandleBinary(d1, makeLayerImageFrame(OpLayerReplace, SlotDrawer1, 1, 1, 1, []byte{9, 8, 7}))
	if bs.count() != 1 {
		t.Fatalf("expected 0x11 replace relayed immediately, got %d", bs.count())
	}

	// Late join receives: 1 snapshot (0x10) + 2 pending frames (stroke seq 2 begin+end) = 3 binary frames.
	late, lateRec, lateBin := newSyncTestClient(h)
	h.JoinRoom(late, code, "Late", "")
	_ = lastCanvasMeta(t, lateRec, 0)
	_ = lastCanvasMeta(t, lateRec, 1)
	if lateBin.count() != 3 {
		t.Fatalf("expected late joiner to receive 1 snapshot + 2 pending stroke frames = 3, got %d", lateBin.count())
	}
	if lateBin.frames[0][0] != OpLayerSnapshot || lateBin.frames[1][0] != OpStrokeBegin || lateBin.frames[2][0] != OpStrokeEnd {
		t.Fatalf("unexpected frame order for late join: %v %v %v", lateBin.frames[0][0], lateBin.frames[1][0], lateBin.frames[2][0])
	}

	// Drawer 1 F5 reconnect restores slot 0 meta + snapshot + pending seq 2 frames.
	h.HandleDisconnect(d1)
	d1New, d1NewRec, d1NewBin := newSyncTestClient(h)
	h.JoinRoom(d1New, code, "", d1Welcome.SessionToken)
	_ = lastCanvasMeta(t, d1NewRec, 0)
	if d1NewBin.count() != 3 {
		t.Fatalf("expected drawer1 restore to receive 3 frames, got %d", d1NewBin.count())
	}
}
