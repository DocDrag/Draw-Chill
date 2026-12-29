package main

import (
	"sync"
	"testing"
	"time"
)

type testRecorder struct {
	mu   sync.Mutex
	msgs []any
}

func newTestClient(h *Hub) (*Client, *testRecorder) {
	rec := &testRecorder{}
	c := newClient(nil, h)
	c.onSendJSON = func(msg any) {
		rec.mu.Lock()
		rec.msgs = append(rec.msgs, msg)
		rec.mu.Unlock()
	}
	return c, rec
}

func (r *testRecorder) reset() {
	r.mu.Lock()
	r.msgs = nil
	r.mu.Unlock()
}

func (r *testRecorder) lastWelcome(t *testing.T) WelcomeMsg {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.msgs) - 1; i >= 0; i-- {
		if w, ok := r.msgs[i].(WelcomeMsg); ok {
			return w
		}
	}
	t.Fatalf("expected WelcomeMsg, got %+v", r.msgs)
	return WelcomeMsg{}
}

func (r *testRecorder) lastState(t *testing.T) RoomStateMsg {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.msgs) - 1; i >= 0; i-- {
		if s, ok := r.msgs[i].(RoomStateMsg); ok {
			return s
		}
	}
	t.Fatalf("expected RoomStateMsg, got %+v", r.msgs)
	return RoomStateMsg{}
}

func (r *testRecorder) hasError(code string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, m := range r.msgs {
		if e, ok := m.(ErrorMsg); ok && e.Code == code {
			return true
		}
	}
	return false
}

func newFastTestHub() *Hub {
	h := NewHub()
	h.CountdownDuration = 120 * time.Millisecond
	h.DrawerGrace = 300 * time.Millisecond
	h.LobbyGrace = 80 * time.Millisecond
	h.HostTransferGrace = 100 * time.Millisecond
	return h
}

func participantByID(s RoomStateMsg, id string) (ParticipantDTO, bool) {
	for _, p := range s.Participants {
		if p.ID == id {
			return p, true
		}
	}
	return ParticipantDTO{}, false
}

func TestInvalidRoomCode(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()
	c, rec := newTestClient(h)

	h.JoinRoom(c, "NOPE99", "Tester", "")
	if !rec.hasError(ErrRoomNotFound) {
		t.Fatalf("expected %s, got %+v", ErrRoomNotFound, rec.msgs)
	}
}

func TestConcurrentDrawerSlotLocking(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	host, hostRec := newTestClient(h)
	h.CreateRoom(host, "Host")
	code := hostRec.lastWelcome(t).RoomCode

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.JoinRoom(c1, code, "A", "")
	h.JoinRoom(c2, code, "B", "")
	r1.reset()
	r2.reset()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		h.SelectRole(c1, RoleDrawer1)
	}()
	go func() {
		defer wg.Done()
		h.SelectRole(c2, RoleDrawer1)
	}()
	wg.Wait()

	takenCount := 0
	if r1.hasError(ErrRoleTaken) {
		takenCount++
	}
	if r2.hasError(ErrRoleTaken) {
		takenCount++
	}
	if takenCount != 1 {
		t.Fatalf("expected exactly 1 %s error, got %d (r1=%+v r2=%+v)", ErrRoleTaken, takenCount, r1.msgs, r2.msgs)
	}

	state := hostRec.lastState(t)
	d1Count := 0
	for _, p := range state.Participants {
		if p.Role == RoleDrawer1 {
			d1Count++
		}
	}
	if d1Count != 1 {
		t.Fatalf("expected exactly 1 drawer1, got %d", d1Count)
	}
}

func TestCountdownFlowAndDrawingTransition(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.CreateRoom(c1, "")
	code := r1.lastWelcome(t).RoomCode
	h.JoinRoom(c2, code, "", "")

	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)

	// Verify auto-naming matches role.
	st := r1.lastState(t)
	p1, _ := participantByID(st, r1.lastWelcome(t).ClientID)
	p2, _ := participantByID(st, r2.lastWelcome(t).ClientID)
	if p1.Name != "ผู้วาด 1" || p2.Name != "ผู้วาด 2" {
		t.Fatalf("unexpected auto names: %q, %q", p1.Name, p2.Name)
	}

	// Only 1 ready -> stays in lobby.
	h.SetReady(c1, true)
	if got := r1.lastState(t).Phase; got != PhaseLobby {
		t.Fatalf("expected lobby when only drawer1 ready, got %s", got)
	}

	// Both ready -> enters countdown.
	h.SetReady(c2, true)
	if got := r1.lastState(t).Phase; got != PhaseCountdown {
		t.Fatalf("expected countdown when both ready, got %s", got)
	}
	if r1.lastState(t).CountdownEndsAt == 0 {
		t.Fatalf("expected non-zero CountdownEndsAt")
	}

	// After countdown elapses -> drawing.
	time.Sleep(200 * time.Millisecond)
	if got := r1.lastState(t).Phase; got != PhaseDrawing {
		t.Fatalf("expected drawing after countdown, got %s", got)
	}
}

func TestCancelReadyDuringCountdown(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, _ := newTestClient(h)
	h.CreateRoom(c1, "P1")
	code := r1.lastWelcome(t).RoomCode
	h.JoinRoom(c2, code, "P2", "")

	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)
	h.SetReady(c1, true)
	h.SetReady(c2, true)
	if r1.lastState(t).Phase != PhaseCountdown {
		t.Fatalf("expected countdown")
	}

	h.SetReady(c1, false)
	if got := r1.lastState(t).Phase; got != PhaseLobby {
		t.Fatalf("expected revert to lobby on unready, got %s", got)
	}

	time.Sleep(180 * time.Millisecond)
	if got := r1.lastState(t).Phase; got != PhaseLobby {
		t.Fatalf("expected room to stay in lobby after cancelled countdown, got %s", got)
	}
}

func TestDrawerDisconnectDuringCountdown(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.CreateRoom(c1, "P1")
	code := r1.lastWelcome(t).RoomCode
	h.JoinRoom(c2, code, "P2", "")

	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)
	h.SetReady(c1, true)
	h.SetReady(c2, true)

	h.HandleDisconnect(c2)
	if got := r1.lastState(t).Phase; got != PhaseLobby {
		t.Fatalf("expected revert to lobby on disconnect during countdown, got %s", got)
	}
	if r2.lastState(t).Phase != PhaseCountdown {
		// Sanity: c2 shouldn't have received updates after disconnect.
		t.Fatalf("disconnected client should not receive new room updates")
	}
}

func TestHostTopicPermissionsAndLateJoin(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.CreateRoom(c1, "Host")
	code := r1.lastWelcome(t).RoomCode
	h.JoinRoom(c2, code, "Friend", "")

	// Host sets topic in lobby.
	h.SetTopic(c1, "แมวกินราเมง")
	if got := r2.lastState(t).Topic; got != "แมวกินราเมง" {
		t.Fatalf("expected topic updated in lobby, got %q", got)
	}

	// Non-host rejected.
	r2.reset()
	h.SetTopic(c2, "hack")
	if !r2.hasError(ErrForbidden) {
		t.Fatalf("expected %s for non-host set_topic", ErrForbidden)
	}

	// Start drawing phase.
	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)
	h.SetReady(c1, true)
	h.SetReady(c2, true)
	time.Sleep(180 * time.Millisecond)
	if r1.lastState(t).Phase != PhaseDrawing {
		t.Fatalf("expected drawing phase")
	}

	// Host edits topic during drawing without changing phase.
	h.SetTopic(c1, "บ้านบนก้อนเมฆ")
	st := r2.lastState(t)
	if st.Topic != "บ้านบนก้อนเมฆ" || st.Phase != PhaseDrawing {
		t.Fatalf("unexpected state after topic edit in drawing: %+v", st)
	}

	// Late join becomes spectator and cannot switch role.
	late, lateRec := newTestClient(h)
	h.JoinRoom(late, code, "Late", "")
	lateWelcome := lateRec.lastWelcome(t)
	lateP, ok := participantByID(lateRec.lastState(t), lateWelcome.ClientID)
	if !ok || lateP.Role != RoleSpectator {
		t.Fatalf("expected late joiner to be spectator, got %+v", lateP)
	}
	lateRec.reset()
	h.SelectRole(late, RoleDrawer1)
	if !lateRec.hasError(ErrInvalidPhase) {
		t.Fatalf("expected %s when late joiner tries select_role", ErrInvalidPhase)
	}
}

func TestDrawerReconnectWithSessionToken(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.CreateRoom(c1, "DrawerOne")
	w1 := r1.lastWelcome(t)
	h.JoinRoom(c2, w1.RoomCode, "DrawerTwo", "")

	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)
	h.SetReady(c1, true)
	h.SetReady(c2, true)
	time.Sleep(180 * time.Millisecond)

	// Simulate F5 disconnect + reconnect using session token.
	h.HandleDisconnect(c1)
	pOffline, _ := participantByID(r2.lastState(t), w1.ClientID)
	if pOffline.Connected {
		t.Fatalf("expected drawer1 offline after disconnect")
	}

	c1New, r1New := newTestClient(h)
	h.JoinRoom(c1New, w1.RoomCode, "", w1.SessionToken)
	w1New := r1New.lastWelcome(t)
	if w1New.ClientID != w1.ClientID {
		t.Fatalf("expected same client id after reconnect, got %s vs %s", w1New.ClientID, w1.ClientID)
	}
	pBack, _ := participantByID(r1New.lastState(t), w1.ClientID)
	if pBack.Role != RoleDrawer1 || !pBack.Connected || !pBack.IsHost {
		t.Fatalf("expected drawer1+host restored, got %+v", pBack)
	}
}

func TestHostTransferOnLeave(t *testing.T) {
	h := newFastTestHub()
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	h.CreateRoom(c1, "Host")
	w1 := r1.lastWelcome(t)
	h.JoinRoom(c2, w1.RoomCode, "Second", "")
	w2 := r2.lastWelcome(t)

	h.LeaveRoom(c1)
	st := r2.lastState(t)
	if st.HostID != w2.ClientID {
		t.Fatalf("expected host transferred to %s, got %s", w2.ClientID, st.HostID)
	}
}

func TestMaxRoomsLimitAndCleanup(t *testing.T) {
	h := newFastTestHub()
	h.MaxRooms = 2
	h.EmptyRoomTTL = 40 * time.Millisecond
	h.CreateRoomCooldown = 0
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	c3, r3 := newTestClient(h)

	h.CreateRoom(c1, "R1")
	w1 := r1.lastWelcome(t)
	h.CreateRoom(c2, "R2")
	_ = r2.lastWelcome(t)

	// 3rd room blocked by MAX_ROOMS = 2.
	r3.reset()
	h.CreateRoom(c3, "R3")
	if !r3.hasError(ErrServerFull) {
		t.Fatalf("expected %s when room limit reached", ErrServerFull)
	}

	// Leave room 1 and wait past EmptyRoomTTL so cleanup frees the slot.
	h.LeaveRoom(c1)
	time.Sleep(60 * time.Millisecond)
	h.cleanupExpiredRooms()
	if h.getRoom(w1.RoomCode) != nil {
		t.Fatalf("expected expired empty room %s deleted", w1.RoomCode)
	}

	// Now room 3 succeeds.
	r3.reset()
	h.CreateRoom(c3, "R3")
	if r3.lastWelcome(t).RoomCode == "" {
		t.Fatalf("expected room creation to succeed after cleanup")
	}
}

func TestMaxParticipantsRoomFullAndRejoinAndLowerLimit(t *testing.T) {
	h := newFastTestHub()
	h.DefaultMaxParticipants = 3
	h.CreateRoomCooldown = 0
	defer h.Stop()

	c1, r1 := newTestClient(h)
	c2, r2 := newTestClient(h)
	c3, r3 := newTestClient(h)
	c4, r4 := newTestClient(h)

	h.CreateRoom(c1, "Host")
	w1 := r1.lastWelcome(t)
	if r1.lastState(t).MaxParticipants != 3 {
		t.Fatalf("expected default max_participants=3, got %d", r1.lastState(t).MaxParticipants)
	}

	h.JoinRoom(c2, w1.RoomCode, "P2", "")
	h.JoinRoom(c3, w1.RoomCode, "P3", "")
	_ = r2.lastWelcome(t)
	_ = r3.lastWelcome(t)

	// 4th fresh joiner blocked with ROOM_FULL.
	r4.reset()
	h.JoinRoom(c4, w1.RoomCode, "P4", "")
	if !r4.hasError(ErrRoomFull) {
		t.Fatalf("expected %s for 4th participant when max=3", ErrRoomFull)
	}

	// Non-host cannot change max_participants.
	five := 5
	r2.reset()
	h.SetMaxParticipants(c2, &five)
	if !r2.hasError(ErrForbidden) {
		t.Fatalf("expected %s for non-host set_max_participants", ErrForbidden)
	}

	// Invalid values (1, 101) rejected.
	one := 1
	tooHigh := 101
	r1.reset()
	h.SetMaxParticipants(c1, &one)
	if !r1.hasError(ErrBadRequest) {
		t.Fatalf("expected %s for max_participants=1", ErrBadRequest)
	}
	r1.reset()
	h.SetMaxParticipants(c1, &tooHigh)
	if !r1.hasError(ErrBadRequest) {
		t.Fatalf("expected %s for max_participants=101", ErrBadRequest)
	}

	// Start drawing and verify disconnected drawer can rejoin even while room is 3/3 full.
	h.SelectRole(c1, RoleDrawer1)
	h.SelectRole(c2, RoleDrawer2)
	h.SetReady(c1, true)
	h.SetReady(c2, true)
	time.Sleep(180 * time.Millisecond)

	h.HandleDisconnect(c1)
	c1Back, r1Back := newTestClient(h)
	h.JoinRoom(c1Back, w1.RoomCode, "", w1.SessionToken)
	if r1Back.lastWelcome(t).ClientID != w1.ClientID {
		t.Fatalf("expected disconnected drawer to rejoin full room with session_token")
	}

	// Host lowers limit to 2 while 3 players are inside -> nobody kicked, 4th blocked.
	two := 2
	h.SetMaxParticipants(c1Back, &two)
	st := r1Back.lastState(t)
	if st.MaxParticipants != 2 || len(st.Participants) != 3 {
		t.Fatalf("expected max=2 with all 3 players kept, got max=%d count=%d", st.MaxParticipants, len(st.Participants))
	}
	r4.reset()
	h.JoinRoom(c4, w1.RoomCode, "P4", "")
	if !r4.hasError(ErrRoomFull) {
		t.Fatalf("expected %s when room over lowered limit", ErrRoomFull)
	}

	// Host sets 0 (unlimited) -> 4th player joins cleanly.
	zero := 0
	h.SetMaxParticipants(c1Back, &zero)
	r4.reset()
	h.JoinRoom(c4, w1.RoomCode, "P4", "")
	if r4.lastWelcome(t).RoomCode != w1.RoomCode {
		t.Fatalf("expected 4th player to join when max_participants=0 (unlimited)")
	}
}

func TestCreateRoomCooldown(t *testing.T) {
	h := newFastTestHub()
	h.MaxRooms = 5
	h.CreateRoomCooldown = 200 * time.Millisecond
	defer h.Stop()

	c, r := newTestClient(h)
	h.CreateRoom(c, "First")
	_ = r.lastWelcome(t)

	r.reset()
	h.CreateRoom(c, "Spam")
	if !r.hasError(ErrRateLimited) {
		t.Fatalf("expected %s on rapid repeat create_room", ErrRateLimited)
	}
}
