package main

import (
	"encoding/binary"
	"fmt"
	"strings"
	"time"
)

type ServerLayer struct {
	ID           uint8
	Name         string
	Visible      bool
	Opacity      int // 0..100
	AlphaLock    bool
	SnapshotMime byte
	SnapshotSeq  uint16
	SnapshotData []byte
}

type BufferedFrame struct {
	LayerID   uint8
	StrokeSeq uint16
	Data      []byte
}

type DrawerCanvasState struct {
	Slot              byte
	BackgroundColor   string
	Layers            []*ServerLayer // bottom-to-top
	ActiveStrokeLayer uint8
	ActiveStrokeSeq   uint16
	PendingFrames     []BufferedFrame
	PendingBytes      int
}

type slotSyncBundle struct {
	meta      CanvasMetaMsg
	binFrames [][]byte
}

func newDrawerCanvasState(slot byte) *DrawerCanvasState {
	return &DrawerCanvasState{
		Slot:            slot,
		BackgroundColor: "#FFFFFF",
		Layers: []*ServerLayer{
			{
				ID:      1,
				Name:    "เลเยอร์ 1",
				Visible: true,
				Opacity: 100,
			},
		},
	}
}

func roleToSlot(role string) (byte, bool) {
	switch role {
	case RoleDrawer1:
		return SlotDrawer1, true
	case RoleDrawer2:
		return SlotDrawer2, true
	default:
		return 255, false
	}
}

func seqAtOrBefore(candidate, snapshotSeq uint16) bool {
	return int16(snapshotSeq-candidate) >= 0
}

func (cs *DrawerCanvasState) findLayer(id uint8) (*ServerLayer, int) {
	for i, l := range cs.Layers {
		if l.ID == id {
			return l, i
		}
	}
	return nil, -1
}

func (cs *DrawerCanvasState) toMetaMsg() CanvasMetaMsg {
	dtos := make([]LayerMetaDTO, 0, len(cs.Layers))
	for _, l := range cs.Layers {
		dtos = append(dtos, LayerMetaDTO{
			ID:        int(l.ID),
			Name:      l.Name,
			Visible:   l.Visible,
			Opacity:   l.Opacity,
			AlphaLock: l.AlphaLock,
		})
	}
	return CanvasMetaMsg{
		Type:            "canvas_meta",
		Slot:            int(cs.Slot),
		BackgroundColor: cs.BackgroundColor,
		Layers:          dtos,
	}
}

func (cs *DrawerCanvasState) appendPendingFrame(layerID uint8, seq uint16, raw []byte) {
	cp := make([]byte, len(raw))
	copy(cp, raw)
	cs.PendingFrames = append(cs.PendingFrames, BufferedFrame{
		LayerID:   layerID,
		StrokeSeq: seq,
		Data:      cp,
	})
	cs.PendingBytes += len(cp)

	// Guard against unbounded memory growth if a drawer never finishes snapping.
	for (len(cs.PendingFrames) > MaxPendingStrokeFrames || cs.PendingBytes > MaxPendingStrokeBytes) && len(cs.PendingFrames) > 0 {
		dropped := cs.PendingFrames[0]
		cs.PendingBytes -= len(dropped.Data)
		cs.PendingFrames = cs.PendingFrames[1:]
	}
}

func (cs *DrawerCanvasState) pruneLayerFrames(layerID uint8, upToSeq uint16, dropAll bool) {
	if len(cs.PendingFrames) == 0 {
		return
	}
	kept := cs.PendingFrames[:0]
	bytesCount := 0
	for _, f := range cs.PendingFrames {
		if f.LayerID == layerID && (dropAll || seqAtOrBefore(f.StrokeSeq, upToSeq)) {
			continue
		}
		kept = append(kept, f)
		bytesCount += len(f.Data)
	}
	cs.PendingFrames = kept
	cs.PendingBytes = bytesCount
}

func (r *Room) canvasViewersLocked(excludeID string) []*Client {
	targets := make([]*Client, 0, len(r.participants))
	for _, p := range r.participants {
		if !p.Connected || p.Conn == nil || p.ID == excludeID {
			continue
		}
		if p.Role == RoleSpectator || (isDrawerRole(p.Role) && p.Peeking) {
			targets = append(targets, p.Conn)
		}
	}
	return targets
}

func (r *Room) buildSlotSyncLocked(slot byte) slotSyncBundle {
	cs := r.canvases[slot]
	if cs == nil {
		cs = newDrawerCanvasState(slot)
		r.canvases[slot] = cs
	}
	meta := cs.toMetaMsg()
	var frames [][]byte

	for _, l := range cs.Layers {
		if len(l.SnapshotData) == 0 {
			continue
		}
		buf := make([]byte, 6+len(l.SnapshotData))
		buf[0] = OpLayerSnapshot
		buf[1] = slot
		buf[2] = l.ID
		buf[3] = l.SnapshotMime
		binary.LittleEndian.PutUint16(buf[4:6], l.SnapshotSeq)
		copy(buf[6:], l.SnapshotData)
		frames = append(frames, buf)
	}

	for _, pf := range cs.PendingFrames {
		cp := make([]byte, len(pf.Data))
		copy(cp, pf.Data)
		frames = append(frames, cp)
	}

	return slotSyncBundle{
		meta:      meta,
		binFrames: frames,
	}
}

func sendSlotSyncs(client *Client, bundles []slotSyncBundle) {
	if client == nil {
		return
	}
	for _, b := range bundles {
		client.SendJSON(b.meta)
		for _, frame := range b.binFrames {
			client.SendBinary(frame)
		}
	}
}

func (h *Hub) requireDrawingDrawer(c *Client) (*Room, *Participant, byte, bool) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrNotInRoom, Message: "คุณยังไม่ได้เข้าห้อง"})
		return nil, nil, 255, false
	}
	r.mu.Lock()
	p := r.participants[pid]
	if p == nil || !p.Connected {
		r.mu.Unlock()
		return nil, nil, 255, false
	}
	if r.Phase != PhaseDrawing {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrInvalidPhase, Message: "ใช้คำสั่งเลเยอร์ได้เฉพาะระหว่างกำลังวาด"})
		return nil, nil, 255, false
	}
	slot, ok := roleToSlot(p.Role)
	if !ok {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrForbidden, Message: "เฉพาะผู้วาดเท่านั้นที่แก้ไขเลเยอร์ได้"})
		return nil, nil, 255, false
	}
	if r.canvases[slot] == nil {
		r.canvases[slot] = newDrawerCanvasState(slot)
	}
	return r, p, slot, true
}

func (h *Hub) LayerAdd(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	cs := r.canvases[slot]
	if len(cs.Layers) >= MaxLayersPerCanvas {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: fmt.Sprintf("เพิ่มได้สูงสุด %d เลเยอร์", MaxLayersPerCanvas)})
		return
	}
	if msg.LayerID < 1 || msg.LayerID > 250 {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "รหัสเลเยอร์ไม่ถูกต้อง"})
		return
	}
	if _, idx := cs.findLayer(uint8(msg.LayerID)); idx >= 0 {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "มีรหัสเลเยอร์นี้อยู่แล้ว"})
		return
	}
	name := sanitizeText(msg.Name, 32)
	if name == "" {
		name = "เลเยอร์ใหม่"
	}
	insertIdx := len(cs.Layers)
	if msg.InsertIndex != nil {
		insertIdx = *msg.InsertIndex
		if insertIdx < 0 {
			insertIdx = 0
		}
		if insertIdx > len(cs.Layers) {
			insertIdx = len(cs.Layers)
		}
	}

	newLayer := &ServerLayer{
		ID:      uint8(msg.LayerID),
		Name:    name,
		Visible: true,
		Opacity: 100,
	}
	cs.Layers = append(cs.Layers, nil)
	copy(cs.Layers[insertIdx+1:], cs.Layers[insertIdx:])
	cs.Layers[insertIdx] = newLayer

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

func (h *Hub) LayerDelete(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	cs := r.canvases[slot]
	if len(cs.Layers) <= 1 {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "ต้องมีอย่างน้อย 1 เลเยอร์"})
		return
	}
	_, idx := cs.findLayer(uint8(msg.LayerID))
	if idx < 0 {
		r.mu.Unlock()
		return
	}
	cs.Layers = append(cs.Layers[:idx], cs.Layers[idx+1:]...)
	cs.pruneLayerFrames(uint8(msg.LayerID), 0, true)

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

func (h *Hub) LayerReorder(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	cs := r.canvases[slot]
	if len(msg.LayerIDs) != len(cs.Layers) {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "รายการลำดับเลเยอร์ไม่ครบ"})
		return
	}

	byID := make(map[uint8]*ServerLayer, len(cs.Layers))
	for _, l := range cs.Layers {
		byID[l.ID] = l
	}
	reordered := make([]*ServerLayer, 0, len(cs.Layers))
	seen := make(map[uint8]bool, len(cs.Layers))
	for _, rawID := range msg.LayerIDs {
		id := uint8(rawID)
		l, exists := byID[id]
		if !exists || seen[id] {
			r.mu.Unlock()
			c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "ลำดับเลเยอร์ไม่ถูกต้อง"})
			return
		}
		seen[id] = true
		reordered = append(reordered, l)
	}
	cs.Layers = reordered

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

func (h *Hub) LayerUpdate(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	cs := r.canvases[slot]
	layer, idx := cs.findLayer(uint8(msg.LayerID))
	if idx < 0 {
		r.mu.Unlock()
		return
	}
	if strings.TrimSpace(msg.Name) != "" {
		if cleaned := sanitizeText(msg.Name, 32); cleaned != "" {
			layer.Name = cleaned
		}
	}
	if msg.Visible != nil {
		layer.Visible = *msg.Visible
	}
	if msg.Opacity != nil {
		op := *msg.Opacity
		if op < 0 {
			op = 0
		}
		if op > 100 {
			op = 100
		}
		layer.Opacity = op
	}
	if msg.AlphaLock != nil {
		layer.AlphaLock = *msg.AlphaLock
	}

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

func (h *Hub) LayerMerge(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	cs := r.canvases[slot]
	if msg.SourceID == msg.TargetID {
		r.mu.Unlock()
		return
	}
	_, srcIdx := cs.findLayer(uint8(msg.SourceID))
	_, dstIdx := cs.findLayer(uint8(msg.TargetID))
	if srcIdx < 0 || dstIdx < 0 {
		r.mu.Unlock()
		return
	}
	cs.Layers = append(cs.Layers[:srcIdx], cs.Layers[srcIdx+1:]...)
	cs.pruneLayerFrames(uint8(msg.SourceID), 0, true)

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

func (h *Hub) SetBackground(c *Client, msg IncomingMsg) {
	r, p, slot, ok := h.requireDrawingDrawer(c)
	if !ok {
		return
	}
	color := strings.ToUpper(strings.TrimSpace(msg.Color))
	if !isValidHexColor(color) {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{Type: "error_msg", Code: ErrBadRequest, Message: "รหัสสีพื้นหลังไม่ถูกต้อง"})
		return
	}
	cs := r.canvases[slot]
	cs.BackgroundColor = color

	r.lastActiveAt = time.Now()
	meta := cs.toMetaMsg()
	targets := r.canvasViewersLocked(p.ID)
	r.mu.Unlock()

	broadcastJSON(targets, meta)
}

// HandleBinary validates drawer slot ownership, updates snapshot/pending-stroke buffers,
// and relays live frames zero-copy to spectators and any peeking other drawer.
func (h *Hub) HandleBinary(c *Client, data []byte) {
	if len(data) < 2 {
		return
	}
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		return
	}
	op := data[0]
	slot := data[1]
	if slot != SlotDrawer1 && slot != SlotDrawer2 {
		return
	}

	var targets []*Client
	shouldRelay := false

	r.mu.Lock()
	if r.Phase != PhaseDrawing {
		r.mu.Unlock()
		return
	}
	sender := r.participants[pid]
	if sender == nil || !sender.Connected {
		r.mu.Unlock()
		return
	}
	expectedSlot, ok := roleToSlot(sender.Role)
	if !ok || slot != expectedSlot {
		r.mu.Unlock()
		return
	}
	cs := r.canvases[slot]
	if cs == nil {
		cs = newDrawerCanvasState(slot)
		r.canvases[slot] = cs
	}

	switch op {
	case OpStrokeBegin:
		if len(data) != 17 {
			r.mu.Unlock()
			return
		}
		layerID := data[2]
		seq := binary.LittleEndian.Uint16(data[15:17])
		cs.ActiveStrokeLayer = layerID
		cs.ActiveStrokeSeq = seq
		cs.appendPendingFrame(layerID, seq, data)
		shouldRelay = true

	case OpStrokePoints:
		if len(data) < 8 {
			r.mu.Unlock()
			return
		}
		count := int(data[2])
		if count == 0 || 3+count*5 != len(data) {
			r.mu.Unlock()
			return
		}
		cs.appendPendingFrame(cs.ActiveStrokeLayer, cs.ActiveStrokeSeq, data)
		shouldRelay = true

	case OpStrokeEnd:
		if len(data) != 2 {
			r.mu.Unlock()
			return
		}
		cs.appendPendingFrame(cs.ActiveStrokeLayer, cs.ActiveStrokeSeq, data)
		shouldRelay = true

	case OpLayerSnapshot, OpLayerReplace:
		if len(data) < 6 || len(data) > MaxLayerSnapshotBytes+6 {
			r.mu.Unlock()
			return
		}
		layerID := data[2]
		mime := data[3]
		if mime != 0 && mime != 1 {
			r.mu.Unlock()
			return
		}
		seq := binary.LittleEndian.Uint16(data[4:6])
		layer, idx := cs.findLayer(layerID)
		if idx >= 0 {
			imgCopy := make([]byte, len(data)-6)
			copy(imgCopy, data[6:])
			layer.SnapshotMime = mime
			layer.SnapshotSeq = seq
			layer.SnapshotData = imgCopy
			cs.pruneLayerFrames(layerID, seq, false)
		}
		if op == OpLayerReplace {
			shouldRelay = true
		}

	default:
		r.mu.Unlock()
		return
	}

	r.lastActiveAt = time.Now()
	if shouldRelay {
		targets = r.canvasViewersLocked(sender.ID)
	}
	r.mu.Unlock()

	if shouldRelay {
		for _, t := range targets {
			t.SendBinary(data)
		}
	}
}
