import type { ClientMessage, ServerMessage } from './protocol';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

const TOKEN_PREFIX = 'drawchill_token_';

// Per-tab identity via window.name: survives F5 reloads in the same tab,
// while Duplicate Tab resets window.name so duplicated tabs don't hijack sessions.
function getTabSessionPrefix(): string {
  try {
    if (!window.name || !window.name.startsWith('dc_tab_')) {
      window.name = `dc_tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
    }
    return `${TOKEN_PREFIX}${window.name}_`;
  } catch {
    return TOKEN_PREFIX;
  }
}

export function getSavedSessionToken(roomCode: string): string {
  try {
    return sessionStorage.getItem(getTabSessionPrefix() + roomCode.toUpperCase()) ?? '';
  } catch {
    return '';
  }
}

export function saveSessionToken(roomCode: string, token: string): void {
  try {
    sessionStorage.setItem(getTabSessionPrefix() + roomCode.toUpperCase(), token);
  } catch {
    // Ignore storage failures (e.g., private mode quota).
  }
}

export function clearSessionToken(roomCode: string): void {
  try {
    sessionStorage.removeItem(getTabSessionPrefix() + roomCode.toUpperCase());
  } catch {
    // Ignore storage failures.
  }
}

export function getWebSocketURL(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws`;
}

export interface WSClientCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onMessage: (msg: ServerMessage) => void;
  onBinary?: (data: ArrayBuffer) => void;
  onOpen?: (isReconnect: boolean) => void;
}

export class WSClient {
  private ws: WebSocket | null = null;
  private callbacks: WSClientCallbacks;
  private manualClose = false;
  private hasOpenedOnce = false;
  private hasFailedOnce = false;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 600;
  private pingTimer: number | null = null;
  private activeRoomCode: string | null = null;

  constructor(callbacks: WSClientCallbacks) {
    this.callbacks = callbacks;
  }

  public setActiveRoom(roomCode: string | null): void {
    this.activeRoomCode = roomCode ? roomCode.toUpperCase() : null;
  }

  public connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.manualClose = false;
    this.callbacks.onStatus(this.hasOpenedOnce || this.hasFailedOnce ? 'reconnecting' : 'connecting');

    const socket = new WebSocket(getWebSocketURL());
    socket.binaryType = 'arraybuffer';
    this.ws = socket;

    socket.onopen = () => {
      const isReconnect = this.hasOpenedOnce;
      this.hasOpenedOnce = true;
      this.hasFailedOnce = false;
      this.reconnectDelay = 600;
      this.callbacks.onStatus('connected');
      this.startPing();
      this.callbacks.onOpen?.(isReconnect);

      // Automatically rejoin active room with session token on reconnect.
      if (isReconnect && this.activeRoomCode) {
        const token = getSavedSessionToken(this.activeRoomCode);
        if (token) {
          this.send({
            type: 'join_room',
            room_code: this.activeRoomCode,
            session_token: token,
          });
        }
      }
    };

    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        this.callbacks.onBinary?.(event.data);
        return;
      }
      if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => this.callbacks.onBinary?.(buf));
        return;
      }
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as ServerMessage;
        this.callbacks.onMessage(msg);
      } catch {
        // Ignore malformed payloads.
      }
    };

    socket.onclose = () => {
      this.stopPing();
      if (this.ws === socket) {
        this.ws = null;
      }
      if (this.manualClose) {
        this.callbacks.onStatus('disconnected');
        return;
      }
      this.hasFailedOnce = true;
      this.callbacks.onStatus('reconnecting');
      this.scheduleReconnect();
    };

    socket.onerror = () => {
      // onclose handles reconnect transition.
    };
  }

  public send(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  public sendBinary(buffer: ArrayBuffer): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(buffer);
    return true;
  }

  public disconnect(): void {
    this.manualClose = true;
    this.stopPing();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatus('disconnected');
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 5000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: 'ping', t: Date.now() });
    }, 20000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
