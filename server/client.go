package main

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	ctrlBufSize  = 64
	binBufSize   = 256
	writeTimeout = 10 * time.Second
	pingInterval = 25 * time.Second
)

// Client wraps a single WebSocket connection with isolated outbound queues.
type Client struct {
	conn *websocket.Conn
	hub  *Hub

	ctrlCh chan []byte
	binCh  chan []byte

	done      chan struct{}
	closeOnce sync.Once
	cancel    context.CancelFunc

	limiter *tokenBucket

	stateMu          sync.RWMutex
	room             *Room
	participantID    string
	lastCreateRoomAt time.Time

	// Optional hooks used in unit tests to capture outbound messages without a real socket.
	onSendJSON   func(msg any)
	onSendBinary func(data []byte)
}

func newClient(conn *websocket.Conn, hub *Hub) *Client {
	return &Client{
		conn:    conn,
		hub:     hub,
		ctrlCh:  make(chan []byte, ctrlBufSize),
		binCh:   make(chan []byte, binBufSize),
		done:    make(chan struct{}),
		limiter: newTokenBucket(30, 40),
	}
}

func (c *Client) setBinding(r *Room, participantID string) {
	c.stateMu.Lock()
	c.room = r
	c.participantID = participantID
	c.stateMu.Unlock()
}

func (c *Client) getBinding() (*Room, string) {
	c.stateMu.RLock()
	r := c.room
	pid := c.participantID
	c.stateMu.RUnlock()
	return r, pid
}

func (c *Client) clearBindingIfRoom(r *Room, pid string) {
	c.stateMu.Lock()
	if c.room == r && (pid == "" || c.participantID == pid) {
		c.room = nil
		c.participantID = ""
	}
	c.stateMu.Unlock()
}

func (c *Client) allowCreateRoom(now time.Time, cooldown time.Duration) bool {
	if cooldown <= 0 {
		return true
	}
	c.stateMu.Lock()
	defer c.stateMu.Unlock()
	if !c.lastCreateRoomAt.IsZero() && now.Sub(c.lastCreateRoomAt) < cooldown {
		return false
	}
	c.lastCreateRoomAt = now
	return true
}

// SendJSON queues a JSON control message without blocking the caller.
// If the client's control buffer overflows (stalled client), the client is closed.
func (c *Client) SendJSON(v any) {
	if c.onSendJSON != nil {
		c.onSendJSON(v)
		return
	}
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	select {
	case <-c.done:
		return
	default:
	}
	select {
	case c.ctrlCh <- data:
	default:
		// Control queue full -> slow/dead client; disconnect without blocking room.
		go c.Close()
	}
}

// SendBinary queues a binary drawing frame without blocking the caller.
// Slow spectators simply drop binary frames (slow-client isolation).
func (c *Client) SendBinary(data []byte) {
	if c.onSendBinary != nil {
		cp := make([]byte, len(data))
		copy(cp, data)
		c.onSendBinary(cp)
		return
	}
	if c.conn == nil {
		return
	}
	select {
	case <-c.done:
		return
	default:
	}
	select {
	case c.binCh <- data:
	default:
		// Drop frame for slow client instead of blocking drawers or other viewers.
	}
}

// Close shuts down the client pumps and underlying WebSocket connection once.
func (c *Client) Close() {
	c.closeOnce.Do(func() {
		close(c.done)
		if c.cancel != nil {
			c.cancel()
		}
		if c.conn != nil {
			_ = c.conn.Close(websocket.StatusNormalClosure, "closing")
		}
	})
}

func (c *Client) run(parentCtx context.Context) {
	ctx, cancel := context.WithCancel(parentCtx)
	c.cancel = cancel
	defer func() {
		c.hub.HandleDisconnect(c)
		c.Close()
	}()

	if c.conn != nil {
		c.conn.SetReadLimit(MaxWSReadBytes)
	}

	go c.writePump(ctx)
	c.readPump(ctx)
}

func (c *Client) readPump(ctx context.Context) {
	for {
		msgType, data, err := c.conn.Read(ctx)
		if err != nil {
			return
		}
		switch msgType {
		case websocket.MessageText:
			if len(data) > MaxJSONFrameBytes {
				c.SendJSON(ErrorMsg{
					Type:    "error_msg",
					Code:    ErrBadRequest,
					Message: "ข้อความควบคุมมีขนาดใหญ่เกินกำหนด",
				})
				continue
			}
			if !c.limiter.allow() {
				c.SendJSON(ErrorMsg{
					Type:    "error_msg",
					Code:    ErrRateLimited,
					Message: "ส่งคำสั่งถี่เกินไป กรุณารอสักครู่",
				})
				continue
			}
			var msg IncomingMsg
			if err := json.Unmarshal(data, &msg); err != nil {
				c.SendJSON(ErrorMsg{
					Type:    "error_msg",
					Code:    ErrBadRequest,
					Message: "รูปแบบข้อความไม่ถูกต้อง",
				})
				continue
			}
			c.hub.HandleControl(c, msg)

		case websocket.MessageBinary:
			c.hub.HandleBinary(c, data)
		}
	}
}

func (c *Client) writePump(ctx context.Context) {
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()

	writeFrame := func(msgType websocket.MessageType, payload []byte) bool {
		wctx, cancel := context.WithTimeout(ctx, writeTimeout)
		err := c.conn.Write(wctx, msgType, payload)
		cancel()
		return err == nil
	}

	for {
		// Always prioritize queued control messages before binary frames.
		select {
		case <-c.done:
			return
		case <-ctx.Done():
			return
		case msg := <-c.ctrlCh:
			if !writeFrame(websocket.MessageText, msg) {
				c.Close()
				return
			}
			continue
		default:
		}

		select {
		case <-c.done:
			return
		case <-ctx.Done():
			return
		case msg := <-c.ctrlCh:
			if !writeFrame(websocket.MessageText, msg) {
				c.Close()
				return
			}
		case bin := <-c.binCh:
			if !writeFrame(websocket.MessageBinary, bin) {
				c.Close()
				return
			}
		case <-ticker.C:
			pctx, cancel := context.WithTimeout(ctx, writeTimeout)
			err := c.conn.Ping(pctx)
			cancel()
			if err != nil {
				c.Close()
				return
			}
		}
	}
}
