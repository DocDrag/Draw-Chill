package main

import (
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	PhaseLobby     = "lobby"
	PhaseCountdown = "countdown"
	PhaseDrawing   = "drawing"

	RoleDrawer1   = "drawer1"
	RoleDrawer2   = "drawer2"
	RoleSpectator = "spectator"

	// Error codes sent in error_msg.
	ErrRoomNotFound = "ROOM_NOT_FOUND"
	ErrRoleTaken    = "ROLE_TAKEN"
	ErrInvalidPhase = "INVALID_PHASE"
	ErrForbidden    = "FORBIDDEN"
	ErrBadRequest   = "BAD_REQUEST"
	ErrRateLimited  = "RATE_LIMITED"
	ErrNotInRoom    = "NOT_IN_ROOM"
	ErrRoomFull     = "ROOM_FULL"
	ErrServerFull   = "SERVER_FULL"

	// Limits & timing defaults.
	MaxNameRunes             = 24
	MaxTopicRunes            = 80
	MaxJSONFrameBytes        = 8192
	MaxWSReadBytes           = 4 * 1024 * 1024 // 4 MB
	DefaultCountdownDuration = 3 * time.Second
	DefaultDrawerGrace       = 2 * time.Minute // matches DefaultEmptyRoomTTL by default
	DefaultLobbyGrace        = 8 * time.Second
	DefaultHostTransferGrace = 5 * time.Second
	DefaultEmptyRoomTTL      = 2 * time.Minute
	DefaultCleanupInterval   = 30 * time.Second
	DefaultMaxRooms          = 5 // 0 = unlimited
	DefaultMaxParticipants   = 5 // 0 = unlimited
	MaxParticipantsHardCap   = 100
	DefaultCreateCooldown    = 3 * time.Second

	// Binary opcodes (Protocol v1).
	OpStrokeBegin   byte = 0x01
	OpStrokePoints  byte = 0x02
	OpStrokeEnd     byte = 0x03
	OpLayerSnapshot byte = 0x10
	OpLayerReplace  byte = 0x11

	SlotDrawer1 byte = 0
	SlotDrawer2 byte = 1

	MaxLayersPerCanvas     = 50
	MaxLayerSnapshotBytes  = 3 * 1024 * 1024 // 3 MB per layer snapshot
	MaxPendingStrokeFrames = 512
	MaxPendingStrokeBytes  = 512 * 1024 // 512 KB per drawer post-snapshot buffer
)

// IncomingMsg represents any client -> server JSON control message.
type IncomingMsg struct {
	Type         string `json:"type"`
	RoomCode     string `json:"room_code,omitempty"`
	Name         string `json:"name,omitempty"`
	SessionToken string `json:"session_token,omitempty"`
	Role         string `json:"role,omitempty"`
	Ready        bool   `json:"ready,omitempty"`
	Topic        string `json:"topic,omitempty"`
	Peeking         bool   `json:"peeking,omitempty"`
	MaxParticipants *int   `json:"max_participants,omitempty"`
	T               int64  `json:"t,omitempty"`

	// Layer / canvas control fields (Phase 3).
	LayerID     int    `json:"layer_id,omitempty"`
	InsertIndex *int   `json:"insert_index,omitempty"`
	LayerIDs    []int  `json:"layer_ids,omitempty"`
	SourceID    int    `json:"source_id,omitempty"`
	TargetID    int    `json:"target_id,omitempty"`
	Visible     *bool  `json:"visible,omitempty"`
	Opacity     *int   `json:"opacity,omitempty"`
	AlphaLock   *bool  `json:"alpha_lock,omitempty"`
	Color       string `json:"color,omitempty"`
}

type LayerMetaDTO struct {
	ID        int    `json:"id"`
	Name      string `json:"name"`
	Visible   bool   `json:"visible"`
	Opacity   int    `json:"opacity"` // 0..100
	AlphaLock bool   `json:"alpha_lock"`
}

type CanvasMetaMsg struct {
	Type            string         `json:"type"`
	Slot            int            `json:"slot"` // 0 = drawer1, 1 = drawer2
	BackgroundColor string         `json:"background_color"`
	Layers          []LayerMetaDTO `json:"layers"` // bottom-to-top
}

// ParticipantDTO is the public representation of a room member.
type ParticipantDTO struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Role      string `json:"role"`
	Ready     bool   `json:"ready"`
	Peeking   bool   `json:"peeking"`
	Connected bool   `json:"connected"`
	IsHost    bool   `json:"is_host"`
}

type WelcomeMsg struct {
	Type         string `json:"type"`
	ClientID     string `json:"client_id"`
	SessionToken string `json:"session_token"`
	RoomCode     string `json:"room_code"`
}

type RoomStateMsg struct {
	Type            string           `json:"type"`
	RoomCode        string           `json:"room_code"`
	HostID          string           `json:"host_id"`
	Topic           string           `json:"topic"`
	Phase           string           `json:"phase"`
	CountdownEndsAt int64            `json:"countdown_ends_at"`
	MaxParticipants int              `json:"max_participants"` // 0 = unlimited
	ServerNow       int64            `json:"server_now"`
	Participants    []ParticipantDTO `json:"participants"`
}

type TopicUpdatedMsg struct {
	Type      string `json:"type"`
	Topic     string `json:"topic"`
	UpdatedBy string `json:"updated_by"`
}

type PhaseChangedMsg struct {
	Type            string `json:"type"`
	Phase           string `json:"phase"`
	CountdownEndsAt int64  `json:"countdown_ends_at"`
	ServerNow       int64  `json:"server_now"`
	Reason          string `json:"reason,omitempty"`
}

type ErrorMsg struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type PongMsg struct {
	Type      string `json:"type"`
	T         int64  `json:"t,omitempty"`
	ServerNow int64  `json:"server_now"`
}

type HelloMsg struct {
	Type      string `json:"type"`
	BuildID   string `json:"build_id"`
	ServerNow int64  `json:"server_now"`
}

func isValidRole(role string) bool {
	return role == RoleDrawer1 || role == RoleDrawer2 || role == RoleSpectator
}

func isDrawerRole(role string) bool {
	return role == RoleDrawer1 || role == RoleDrawer2
}

func isValidHexColor(s string) bool {
	if len(s) != 7 || s[0] != '#' {
		return false
	}
	for i := 1; i < 7; i++ {
		c := s[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

// sanitizeText strips control characters, trims whitespace, and caps rune length.
func sanitizeText(s string, maxRunes int) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	count := 0
	for _, r := range s {
		if unicode.IsControl(r) {
			if r == '\t' {
				r = ' '
			} else {
				continue
			}
		}
		if count >= maxRunes {
			break
		}
		b.WriteRune(r)
		count++
	}
	res := strings.TrimSpace(b.String())
	if !utf8.ValidString(res) {
		return ""
	}
	return res
}

// tokenBucket enforces a simple per-client control message rate limit.
type tokenBucket struct {
	mu     sync.Mutex
	tokens float64
	burst  float64
	rate   float64 // tokens per second
	last   time.Time
}

func newTokenBucket(rate, burst float64) *tokenBucket {
	return &tokenBucket{
		tokens: burst,
		burst:  burst,
		rate:   rate,
		last:   time.Now(),
	}
}

func (tb *tokenBucket) allow() bool {
	tb.mu.Lock()
	defer tb.mu.Unlock()
	now := time.Now()
	elapsed := now.Sub(tb.last).Seconds()
	if elapsed > 0 {
		tb.tokens += elapsed * tb.rate
		if tb.tokens > tb.burst {
			tb.tokens = tb.burst
		}
		tb.last = now
	}
	if tb.tokens < 1 {
		return false
	}
	tb.tokens -= 1
	return true
}
