package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"sync"
	"time"
)

const roomCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const roomCodeLength = 6

type Participant struct {
	ID           string
	SessionToken string
	Name         string
	AutoNamed    bool
	GuestIndex   int
	JoinSeq      uint64
	Role         string
	Ready        bool
	Peeking      bool
	Connected    bool
	Conn         *Client
	graceTimer   *time.Timer
}

func (p *Participant) defaultNameForRole(role string) string {
	switch role {
	case RoleDrawer1:
		return "ผู้วาด 1"
	case RoleDrawer2:
		return "ผู้วาด 2"
	default:
		if p.GuestIndex > 0 {
			return fmt.Sprintf("ผู้ชม %d", p.GuestIndex)
		}
		return "ผู้ชม"
	}
}

type Room struct {
	hub *Hub
	mu  sync.Mutex

	Code              string
	HostID            string
	hostTransferSeq   uint64
	hostTransferTimer *time.Timer

	Topic           string
	Phase           string
	MaxParticipants int // 0 = unlimited
	CountdownEndsAt int64
	countdownSeq    uint64
	countdownTimer  *time.Timer

	nextJoinSeq    uint64
	nextGuestIndex int
	participants   map[string]*Participant
	canvases       [2]*DrawerCanvasState
	lastActiveAt   time.Time
}

type Hub struct {
	mu    sync.RWMutex
	rooms map[string]*Room

	// Configurable limits & durations (overridden via env or unit tests).
	MaxRooms               int
	DefaultMaxParticipants int
	CreateRoomCooldown     time.Duration
	CountdownDuration      time.Duration
	DrawerGrace            time.Duration
	LobbyGrace             time.Duration
	HostTransferGrace      time.Duration
	EmptyRoomTTL           time.Duration

	stopCleanup chan struct{}
	stopOnce    sync.Once
}

func NewHub() *Hub {
	h := &Hub{
		rooms:                  make(map[string]*Room),
		MaxRooms:               DefaultMaxRooms,
		DefaultMaxParticipants: DefaultMaxParticipants,
		CreateRoomCooldown:     DefaultCreateCooldown,
		CountdownDuration:      DefaultCountdownDuration,
		DrawerGrace:            DefaultDrawerGrace,
		LobbyGrace:             DefaultLobbyGrace,
		HostTransferGrace:      DefaultHostTransferGrace,
		EmptyRoomTTL:           DefaultEmptyRoomTTL,
		stopCleanup:            make(chan struct{}),
	}
	return h
}

func (h *Hub) StartCleanupLoop(interval time.Duration) {
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-h.stopCleanup:
				return
			case <-ticker.C:
				h.cleanupExpiredRooms()
			}
		}
	}()
}

func (h *Hub) Stop() {
	h.stopOnce.Do(func() {
		close(h.stopCleanup)
	})
}

func (h *Hub) cleanupExpiredRooms() {
	now := time.Now()
	h.mu.Lock()
	defer h.mu.Unlock()

	for code, r := range h.rooms {
		r.mu.Lock()
		connectedCount := 0
		for _, p := range r.participants {
			if p.Connected {
				connectedCount++
			}
		}
		expired := connectedCount == 0 && now.Sub(r.lastActiveAt) > h.EmptyRoomTTL
		if expired {
			r.stopTimersLocked()
		}
		r.mu.Unlock()
		if expired {
			delete(h.rooms, code)
		}
	}
}

func (r *Room) stopTimersLocked() {
	if r.countdownTimer != nil {
		r.countdownTimer.Stop()
		r.countdownTimer = nil
	}
	r.countdownSeq++
	if r.hostTransferTimer != nil {
		r.hostTransferTimer.Stop()
		r.hostTransferTimer = nil
	}
	r.hostTransferSeq++
	for _, p := range r.participants {
		if p.graceTimer != nil {
			p.graceTimer.Stop()
			p.graceTimer = nil
		}
	}
}

func (h *Hub) generateRoomCodeLocked() string {
	for i := 0; i < 64; i++ {
		code := randomFromAlphabet(roomCodeAlphabet, roomCodeLength)
		if _, exists := h.rooms[code]; !exists {
			return code
		}
	}
	// Extremely unlikely fallback: 8 chars
	return randomFromAlphabet(roomCodeAlphabet, roomCodeLength+2)
}

func randomFromAlphabet(alphabet string, length int) string {
	b := make([]byte, length)
	max := big.NewInt(int64(len(alphabet)))
	for i := 0; i < length; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			b[i] = alphabet[i%len(alphabet)]
			continue
		}
		b[i] = alphabet[n.Int64()]
	}
	return string(b)
}

func randomHex(numBytes int) string {
	buf := make([]byte, numBytes)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func (h *Hub) getRoom(code string) *Room {
	h.mu.RLock()
	r := h.rooms[code]
	h.mu.RUnlock()
	return r
}

func (h *Hub) HandleControl(c *Client, msg IncomingMsg) {
	switch msg.Type {
	case "ping":
		c.SendJSON(PongMsg{
			Type:      "pong",
			T:         msg.T,
			ServerNow: time.Now().UnixMilli(),
		})
	case "create_room":
		h.CreateRoom(c, msg.Name)
	case "join_room":
		h.JoinRoom(c, msg.RoomCode, msg.Name, msg.SessionToken)
	case "leave_room":
		h.LeaveRoom(c)
	case "select_role":
		h.SelectRole(c, msg.Role)
	case "set_ready":
		h.SetReady(c, msg.Ready)
	case "set_topic":
		h.SetTopic(c, msg.Topic)
	case "set_peek":
		h.SetPeek(c, msg.Peeking)
	case "return_to_lobby":
		h.ReturnToLobby(c)
	case "set_max_participants":
		h.SetMaxParticipants(c, msg.MaxParticipants)
	case "layer_add":
		h.LayerAdd(c, msg)
	case "layer_delete":
		h.LayerDelete(c, msg)
	case "layer_reorder":
		h.LayerReorder(c, msg)
	case "layer_update":
		h.LayerUpdate(c, msg)
	case "layer_merge":
		h.LayerMerge(c, msg)
	case "set_background":
		h.SetBackground(c, msg)
	default:
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrBadRequest,
			Message: "ไม่รู้จักคำสั่งที่ส่งมา",
		})
	}
}

func (h *Hub) CreateRoom(c *Client, rawName string) {
	if !c.allowCreateRoom(time.Now(), h.CreateRoomCooldown) {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrRateLimited,
			Message: "สร้างห้องถี่เกินไป กรุณารอสักครู่",
		})
		return
	}

	// Leave any previously bound room first.
	h.LeaveRoom(c)

	name := sanitizeText(rawName, MaxNameRunes)

	h.mu.Lock()
	if h.MaxRooms > 0 && len(h.rooms) >= h.MaxRooms {
		cur := len(h.rooms)
		max := h.MaxRooms
		h.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrServerFull,
			Message: fmt.Sprintf("เซิร์ฟเวอร์เปิดห้องครบตามจำกัดแล้ว (%d/%d ห้อง) กรุณาลองใหม่ภายหลัง", cur, max),
		})
		return
	}
	code := h.generateRoomCodeLocked()
	r := &Room{
		hub:             h,
		Code:            code,
		Phase:           PhaseLobby,
		MaxParticipants: h.DefaultMaxParticipants,
		participants:    make(map[string]*Participant),
		canvases:        [2]*DrawerCanvasState{newDrawerCanvasState(SlotDrawer1), newDrawerCanvasState(SlotDrawer2)},
		lastActiveAt:    time.Now(),
	}
	h.rooms[code] = r
	h.mu.Unlock()

	var welcome WelcomeMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	r.nextJoinSeq++
	r.nextGuestIndex++
	p := &Participant{
		ID:           "c_" + randomHex(4),
		SessionToken: randomHex(16),
		AutoNamed:    name == "",
		GuestIndex:   r.nextGuestIndex,
		JoinSeq:      r.nextJoinSeq,
		Role:         RoleSpectator,
		Connected:    true,
		Conn:         c,
	}
	if p.AutoNamed {
		p.Name = p.defaultNameForRole(p.Role)
	} else {
		p.Name = name
	}
	r.participants[p.ID] = p
	r.HostID = p.ID
	r.lastActiveAt = time.Now()
	c.setBinding(r, p.ID)

	welcome = WelcomeMsg{
		Type:         "welcome",
		ClientID:     p.ID,
		SessionToken: p.SessionToken,
		RoomCode:     r.Code,
	}
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	c.SendJSON(welcome)
	broadcastJSON(targets, state)
}

func (h *Hub) JoinRoom(c *Client, rawCode, rawName, sessionToken string) {
	code := strings.ToUpper(sanitizeText(rawCode, 16))
	if code == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrBadRequest,
			Message: "กรุณากรอกรหัสห้อง",
		})
		return
	}

	r := h.getRoom(code)
	if r == nil {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrRoomNotFound,
			Message: "ไม่พบห้องรหัสนี้ หรือห้องหมดอายุแล้ว",
		})
		return
	}

	// If client was previously bound to another room, leave it cleanly.
	if oldRoom, _ := c.getBinding(); oldRoom != nil && oldRoom != r {
		h.LeaveRoom(c)
	}

	name := sanitizeText(rawName, MaxNameRunes)
	token := strings.TrimSpace(sessionToken)

	var welcome WelcomeMsg
	var state RoomStateMsg
	var targets []*Client
	var oldConnToClose *Client

	r.mu.Lock()
	var existing *Participant
	if token != "" {
		for _, p := range r.participants {
			if p.SessionToken == token {
				existing = p
				break
			}
		}
	}

	if existing != nil {
		if existing.graceTimer != nil {
			existing.graceTimer.Stop()
			existing.graceTimer = nil
		}
		if existing.ID == r.HostID && r.hostTransferTimer != nil {
			r.hostTransferTimer.Stop()
			r.hostTransferTimer = nil
			r.hostTransferSeq++
		}
		if existing.Conn != nil && existing.Conn != c {
			oldConnToClose = existing.Conn
			oldConnToClose.clearBindingIfRoom(r, existing.ID)
		}
		existing.Conn = c
		existing.Connected = true
		if name != "" && existing.AutoNamed {
			existing.Name = name
			existing.AutoNamed = false
		}
		r.lastActiveAt = time.Now()
		c.setBinding(r, existing.ID)

		welcome = WelcomeMsg{
			Type:         "welcome",
			ClientID:     existing.ID,
			SessionToken: existing.SessionToken,
			RoomCode:     r.Code,
		}
		var syncBundles []slotSyncBundle
		if r.Phase == PhaseDrawing {
			if existing.Role == RoleSpectator {
				syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer1), r.buildSlotSyncLocked(SlotDrawer2))
			} else if existing.Role == RoleDrawer1 {
				syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer1))
				if existing.Peeking {
					syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer2))
				}
			} else if existing.Role == RoleDrawer2 {
				syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer2))
				if existing.Peeking {
					syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer1))
				}
			}
		}
		state, targets = r.snapshotAndTargetsLocked()
		r.mu.Unlock()

		if oldConnToClose != nil {
			go oldConnToClose.Close()
		}
		c.SendJSON(welcome)
		broadcastJSON(targets, state)
		sendSlotSyncs(c, syncBundles)
		return
	}

	// Fresh join: enforce per-room participant cap (reconnects above always pass).
	if r.MaxParticipants > 0 && len(r.participants) >= r.MaxParticipants {
		cur := len(r.participants)
		max := r.MaxParticipants
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrRoomFull,
			Message: fmt.Sprintf("ห้องนี้เต็มแล้ว (%d/%d คน)", cur, max),
		})
		return
	}

	// Fresh join: always enters as spectator (also satisfies late-join rule).
	r.nextJoinSeq++
	r.nextGuestIndex++
	p := &Participant{
		ID:           "c_" + randomHex(4),
		SessionToken: randomHex(16),
		AutoNamed:    name == "",
		GuestIndex:   r.nextGuestIndex,
		JoinSeq:      r.nextJoinSeq,
		Role:         RoleSpectator,
		Ready:        false,
		Peeking:      false,
		Connected:    true,
		Conn:         c,
	}
	if p.AutoNamed {
		p.Name = p.defaultNameForRole(p.Role)
	} else {
		p.Name = name
	}
	r.participants[p.ID] = p
	if r.HostID == "" {
		r.HostID = p.ID
	}
	r.lastActiveAt = time.Now()
	c.setBinding(r, p.ID)

	welcome = WelcomeMsg{
		Type:         "welcome",
		ClientID:     p.ID,
		SessionToken: p.SessionToken,
		RoomCode:     r.Code,
	}
	var syncBundles []slotSyncBundle
	if r.Phase == PhaseDrawing {
		syncBundles = append(syncBundles, r.buildSlotSyncLocked(SlotDrawer1), r.buildSlotSyncLocked(SlotDrawer2))
	}
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	c.SendJSON(welcome)
	broadcastJSON(targets, state)
	sendSlotSyncs(c, syncBundles)
}

func (h *Hub) SelectRole(c *Client, role string) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้เข้าห้อง",
		})
		return
	}
	if !isValidRole(role) {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrBadRequest,
			Message: "บทบาทที่เลือกไม่ถูกต้อง",
		})
		return
	}

	var state RoomStateMsg
	var targets []*Client
	var errMsg *ErrorMsg

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "ไม่พบข้อมูลผู้ใช้งานในห้อง",
		})
		return
	}
	if r.Phase != PhaseLobby {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrInvalidPhase,
			Message: "ห้องเริ่มไปแล้ว ไม่สามารถเปลี่ยนบทบาทได้",
		})
		return
	}

	if isDrawerRole(role) {
		for _, other := range r.participants {
			if other.ID != p.ID && other.Role == role {
				errMsg = &ErrorMsg{
					Type:    "error_msg",
					Code:    ErrRoleTaken,
					Message: "ช่องนี้มีคนเลือกไปแล้ว",
				}
				break
			}
		}
	}
	if errMsg != nil {
		r.mu.Unlock()
		c.SendJSON(*errMsg)
		return
	}

	if p.Role != role {
		p.Role = role
		p.Ready = false
		p.Peeking = false
		if p.AutoNamed {
			p.Name = p.defaultNameForRole(role)
		}
	}
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, state)
}

func (h *Hub) SetReady(c *Client, ready bool) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้เข้าห้อง",
		})
		return
	}

	var state RoomStateMsg
	var phaseMsg *PhaseChangedMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		return
	}
	if !isDrawerRole(p.Role) {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrForbidden,
			Message: "เฉพาะผู้วาดเท่านั้นที่กดเตรียมพร้อมได้",
		})
		return
	}
	if r.Phase == PhaseDrawing || (r.Phase == PhaseCountdown && ready) {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrInvalidPhase,
			Message: "ไม่สามารถเปลี่ยนสถานะเตรียมพร้อมในตอนนี้ได้",
		})
		return
	}

	p.Ready = ready
	r.lastActiveAt = time.Now()

	if r.Phase == PhaseCountdown && !ready {
		pm := r.cancelCountdownLocked("ผู้วาดยกเลิกการเตรียมพร้อม")
		phaseMsg = &pm
	} else if r.Phase == PhaseLobby && r.bothDrawersReadyLocked() {
		pm := r.startCountdownLocked()
		phaseMsg = &pm
	}

	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	if phaseMsg != nil {
		broadcastJSON(targets, *phaseMsg)
	}
	broadcastJSON(targets, state)
}

func (h *Hub) SetTopic(c *Client, rawTopic string) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้เข้าห้อง",
		})
		return
	}

	topic := sanitizeText(rawTopic, MaxTopicRunes)

	var topicMsg TopicUpdatedMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		return
	}
	if p.ID != r.HostID {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrForbidden,
			Message: "เฉพาะเจ้าของห้องเท่านั้นที่ตั้งหรือแก้ไขหัวข้อได้",
		})
		return
	}
	r.Topic = topic
	r.lastActiveAt = time.Now()
	topicMsg = TopicUpdatedMsg{
		Type:      "topic_updated",
		Topic:     topic,
		UpdatedBy: p.Name,
	}
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, topicMsg)
	broadcastJSON(targets, state)
}

func (h *Hub) SetPeek(c *Client, peeking bool) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้เข้าห้อง",
		})
		return
	}

	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		return
	}
	if !isDrawerRole(p.Role) {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrForbidden,
			Message: "เฉพาะผู้วาดเท่านั้นที่ใช้ปุ่มดูอีกฝั่งได้",
		})
		return
	}
	p.Peeking = peeking
	r.lastActiveAt = time.Now()
	var syncBundles []slotSyncBundle
	if peeking && r.Phase == PhaseDrawing {
		otherSlot := SlotDrawer2
		if p.Role == RoleDrawer2 {
			otherSlot = SlotDrawer1
		}
		syncBundles = append(syncBundles, r.buildSlotSyncLocked(otherSlot))
	}
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, state)
	sendSlotSyncs(c, syncBundles)
}

func (h *Hub) SetMaxParticipants(c *Client, rawMax *int) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้อยู่ในห้อง",
		})
		return
	}
	if rawMax == nil || (*rawMax != 0 && (*rawMax < 2 || *rawMax > MaxParticipantsHardCap)) {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrBadRequest,
			Message: fmt.Sprintf("ตั้งจำนวนคนสูงสุดได้เป็นไม่จำกัด (0) หรือ 2–%d คน", MaxParticipantsHardCap),
		})
		return
	}

	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "ไม่พบข้อมูลผู้เล่นในห้อง",
		})
		return
	}
	if r.HostID != p.ID {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrForbidden,
			Message: "เฉพาะเจ้าของห้องเท่านั้นที่ปรับจำนวนคนสูงสุดได้",
		})
		return
	}
	r.MaxParticipants = *rawMax
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, state)
}

func (h *Hub) ReturnToLobby(c *Client) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrNotInRoom,
			Message: "คุณยังไม่ได้เข้าห้อง",
		})
		return
	}

	var phaseMsg PhaseChangedMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil || p.ID != r.HostID {
		r.mu.Unlock()
		c.SendJSON(ErrorMsg{
			Type:    "error_msg",
			Code:    ErrForbidden,
			Message: "เฉพาะเจ้าของห้องเท่านั้นที่เริ่มรอบใหม่ได้",
		})
		return
	}

	if r.countdownTimer != nil {
		r.countdownTimer.Stop()
		r.countdownTimer = nil
	}
	r.countdownSeq++
	r.Phase = PhaseLobby
	r.CountdownEndsAt = 0
	r.canvases = [2]*DrawerCanvasState{newDrawerCanvasState(SlotDrawer1), newDrawerCanvasState(SlotDrawer2)}

	for id, member := range r.participants {
		member.Ready = false
		member.Peeking = false
		if !member.Connected {
			if member.graceTimer != nil {
				member.graceTimer.Stop()
				member.graceTimer = nil
			}
			delete(r.participants, id)
		}
	}
	r.lastActiveAt = time.Now()
	phaseMsg = PhaseChangedMsg{
		Type:      "phase_changed",
		Phase:     PhaseLobby,
		ServerNow: time.Now().UnixMilli(),
		Reason:    "เจ้าของห้องเริ่มรอบใหม่",
	}
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, phaseMsg)
	broadcastJSON(targets, state)
}

func (h *Hub) LeaveRoom(c *Client) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		return
	}
	c.clearBindingIfRoom(r, pid)

	var phaseMsg *PhaseChangedMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil {
		r.mu.Unlock()
		return
	}
	if p.Conn != nil && p.Conn != c {
		r.mu.Unlock()
		return
	}
	if p.graceTimer != nil {
		p.graceTimer.Stop()
		p.graceTimer = nil
	}
	wasDrawer := isDrawerRole(p.Role)
	wasHost := p.ID == r.HostID
	delete(r.participants, pid)

	if wasDrawer && r.Phase == PhaseCountdown {
		pm := r.cancelCountdownLocked("ผู้วาดออกจากห้อง")
		phaseMsg = &pm
	}
	if wasHost {
		r.transferHostNowLocked()
	}
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	if phaseMsg != nil {
		broadcastJSON(targets, *phaseMsg)
	}
	broadcastJSON(targets, state)
}

func (h *Hub) HandleDisconnect(c *Client) {
	r, pid := c.getBinding()
	if r == nil || pid == "" {
		return
	}
	c.clearBindingIfRoom(r, pid)

	var phaseMsg *PhaseChangedMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	p := r.participants[pid]
	if p == nil || p.Conn != c {
		r.mu.Unlock()
		return
	}
	p.Connected = false
	p.Conn = nil
	r.lastActiveAt = time.Now()

	if isDrawerRole(p.Role) && r.Phase == PhaseCountdown {
		p.Ready = false
		pm := r.cancelCountdownLocked("ผู้วาดหลุดการเชื่อมต่อ")
		phaseMsg = &pm
	} else if r.Phase == PhaseLobby {
		p.Ready = false
	}

	if p.graceTimer != nil {
		p.graceTimer.Stop()
	}
	grace := h.LobbyGrace
	if r.Phase == PhaseDrawing && isDrawerRole(p.Role) {
		grace = h.DrawerGrace
	}
	capturedP := p
	p.graceTimer = time.AfterFunc(grace, func() {
		r.onParticipantGraceExpired(capturedP)
	})

	if p.ID == r.HostID && r.hasOtherConnectedLocked(p.ID) {
		if r.hostTransferTimer != nil {
			r.hostTransferTimer.Stop()
		}
		r.hostTransferSeq++
		seq := r.hostTransferSeq
		r.hostTransferTimer = time.AfterFunc(h.HostTransferGrace, func() {
			r.onHostTransferTimeout(seq, p.ID)
		})
	}

	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	if phaseMsg != nil {
		broadcastJSON(targets, *phaseMsg)
	}
	broadcastJSON(targets, state)
}

func (r *Room) onParticipantGraceExpired(target *Participant) {
	var phaseMsg *PhaseChangedMsg
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	cur := r.participants[target.ID]
	if cur != target || cur.Connected {
		r.mu.Unlock()
		return
	}
	cur.graceTimer = nil
	wasDrawer := isDrawerRole(cur.Role)
	wasHost := cur.ID == r.HostID
	delete(r.participants, cur.ID)

	if wasDrawer && r.Phase == PhaseCountdown {
		pm := r.cancelCountdownLocked("ผู้วาดหลุดการเชื่อมต่อ")
		phaseMsg = &pm
	}
	if wasHost {
		r.transferHostNowLocked()
	}
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	if phaseMsg != nil {
		broadcastJSON(targets, *phaseMsg)
	}
	broadcastJSON(targets, state)
}

func (r *Room) onHostTransferTimeout(seq uint64, oldHostID string) {
	var state RoomStateMsg
	var targets []*Client

	r.mu.Lock()
	if r.hostTransferSeq != seq || r.HostID != oldHostID {
		r.mu.Unlock()
		return
	}
	oldHost := r.participants[oldHostID]
	if oldHost != nil && oldHost.Connected {
		r.mu.Unlock()
		return
	}
	r.hostTransferTimer = nil
	r.transferHostNowLocked()
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, state)
}

func (r *Room) bothDrawersReadyLocked() bool {
	var d1, d2 *Participant
	for _, p := range r.participants {
		if p.Role == RoleDrawer1 {
			d1 = p
		} else if p.Role == RoleDrawer2 {
			d2 = p
		}
	}
	return d1 != nil && d2 != nil && d1.Connected && d2.Connected && d1.Ready && d2.Ready
}

func (r *Room) startCountdownLocked() PhaseChangedMsg {
	if r.countdownTimer != nil {
		r.countdownTimer.Stop()
	}
	r.countdownSeq++
	seq := r.countdownSeq
	dur := r.hub.CountdownDuration
	if dur <= 0 {
		dur = DefaultCountdownDuration
	}
	now := time.Now().UnixMilli()
	r.Phase = PhaseCountdown
	r.CountdownEndsAt = now + dur.Milliseconds()

	r.countdownTimer = time.AfterFunc(dur, func() {
		r.onCountdownFinished(seq)
	})

	return PhaseChangedMsg{
		Type:            "phase_changed",
		Phase:           PhaseCountdown,
		CountdownEndsAt: r.CountdownEndsAt,
		ServerNow:       now,
	}
}

func (r *Room) cancelCountdownLocked(reason string) PhaseChangedMsg {
	if r.countdownTimer != nil {
		r.countdownTimer.Stop()
		r.countdownTimer = nil
	}
	r.countdownSeq++
	r.Phase = PhaseLobby
	r.CountdownEndsAt = 0
	r.canvases = [2]*DrawerCanvasState{newDrawerCanvasState(SlotDrawer1), newDrawerCanvasState(SlotDrawer2)}
	return PhaseChangedMsg{
		Type:      "phase_changed",
		Phase:     PhaseLobby,
		ServerNow: time.Now().UnixMilli(),
		Reason:    reason,
	}
}

func (r *Room) onCountdownFinished(seq uint64) {
	var phaseMsg PhaseChangedMsg
	var state RoomStateMsg
	var targets []*Client
	var spectatorTargets []*Client
	var initMeta0, initMeta1 CanvasMetaMsg
	enteredDrawing := false

	r.mu.Lock()
	if r.Phase != PhaseCountdown || r.countdownSeq != seq {
		r.mu.Unlock()
		return
	}
	r.countdownTimer = nil
	if !r.bothDrawersReadyLocked() {
		phaseMsg = r.cancelCountdownLocked("ผู้วาดยังไม่พร้อมครบทั้งสองฝั่ง")
	} else {
		r.Phase = PhaseDrawing
		r.CountdownEndsAt = 0
		r.canvases = [2]*DrawerCanvasState{newDrawerCanvasState(SlotDrawer1), newDrawerCanvasState(SlotDrawer2)}
		initMeta0 = r.canvases[0].toMetaMsg()
		initMeta1 = r.canvases[1].toMetaMsg()
		spectatorTargets = r.canvasViewersLocked("")
		enteredDrawing = true
		phaseMsg = PhaseChangedMsg{
			Type:      "phase_changed",
			Phase:     PhaseDrawing,
			ServerNow: time.Now().UnixMilli(),
		}
	}
	r.lastActiveAt = time.Now()
	state, targets = r.snapshotAndTargetsLocked()
	r.mu.Unlock()

	broadcastJSON(targets, phaseMsg)
	broadcastJSON(targets, state)
	if enteredDrawing {
		broadcastJSON(spectatorTargets, initMeta0)
		broadcastJSON(spectatorTargets, initMeta1)
	}
}

func (r *Room) hasOtherConnectedLocked(excludeID string) bool {
	for _, p := range r.participants {
		if p.ID != excludeID && p.Connected {
			return true
		}
	}
	return false
}

func (r *Room) transferHostNowLocked() {
	if r.hostTransferTimer != nil {
		r.hostTransferTimer.Stop()
		r.hostTransferTimer = nil
	}
	r.hostTransferSeq++

	sorted := r.sortedParticipantsLocked()
	for _, p := range sorted {
		if p.Connected {
			r.HostID = p.ID
			return
		}
	}
	if len(sorted) > 0 {
		r.HostID = sorted[0].ID
		return
	}
	r.HostID = ""
}

func (r *Room) sortedParticipantsLocked() []*Participant {
	list := make([]*Participant, 0, len(r.participants))
	for _, p := range r.participants {
		list = append(list, p)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].JoinSeq < list[j].JoinSeq
	})
	return list
}

func (r *Room) snapshotAndTargetsLocked() (RoomStateMsg, []*Client) {
	sorted := r.sortedParticipantsLocked()
	dtos := make([]ParticipantDTO, 0, len(sorted))
	targets := make([]*Client, 0, len(sorted))
	for _, p := range sorted {
		dtos = append(dtos, ParticipantDTO{
			ID:        p.ID,
			Name:      p.Name,
			Role:      p.Role,
			Ready:     p.Ready,
			Peeking:   p.Peeking,
			Connected: p.Connected,
			IsHost:    p.ID == r.HostID,
		})
		if p.Connected && p.Conn != nil {
			targets = append(targets, p.Conn)
		}
	}
	state := RoomStateMsg{
		Type:            "room_state",
		RoomCode:        r.Code,
		HostID:          r.HostID,
		Topic:           r.Topic,
		Phase:           r.Phase,
		CountdownEndsAt: r.CountdownEndsAt,
		MaxParticipants: r.MaxParticipants,
		ServerNow:       time.Now().UnixMilli(),
		Participants:    dtos,
	}
	return state, targets
}

func broadcastJSON(targets []*Client, msg any) {
	for _, t := range targets {
		t.SendJSON(msg)
	}
}
