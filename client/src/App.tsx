import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearSessionToken,
  getSavedSessionToken,
  saveSessionToken,
  WSClient,
  type ConnectionStatus,
} from './net/wsClient';
import {
  decodeBinaryFrame,
  type ClientMessage,
  type Role,
  type RoomState,
  type ServerMessage,
} from './net/protocol';
import { RemoteCanvasRenderer } from './canvas/spectator';
import { HomeView } from './app/HomeView';
import { LobbyView } from './app/LobbyView';
import { StageShellView } from './app/StageShellView';
import type { DrawerSyncHandle } from './app/DrawerWorkspace';

const NICKNAME_KEY = 'drawchill_nickname';
const THEME_KEY = 'drawchill_theme';

function loadSavedTheme(): 'light' | 'dark' {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function getInitialRoomCodeFromURL(): string {
  const params = new URLSearchParams(window.location.search);
  return (params.get('room') ?? '').trim().toUpperCase();
}

function loadSavedNickname(): string {
  try {
    return localStorage.getItem(NICKNAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveNickname(name: string): void {
  try {
    localStorage.setItem(NICKNAME_KEY, name);
  } catch {
    // Ignore storage failures.
  }
}

export function App() {
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [room, setRoom] = useState<RoomState | null>(null);
  const [myClientId, setMyClientId] = useState<string>('');
  const [clockOffsetMs, setClockOffsetMs] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [initialRoomCode] = useState<string>(() => getInitialRoomCodeFromURL());
  const [savedName] = useState<string>(() => loadSavedNickname());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadSavedTheme());

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Ignore storage failures.
      }
      return next;
    });
  }, []);

  const clientRef = useRef<WSClient | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const drawerSyncRef = useRef<DrawerSyncHandle | null>(null);
  const loadedBuildIdRef = useRef<string | null>(null);

  // Two persistent remote renderers (slot 0 = drawer1, slot 1 = drawer2).
  const leftRenderer = useMemo(() => new RemoteCanvasRenderer(0), []);
  const rightRenderer = useMemo(() => new RemoteCanvasRenderer(1), []);

  // Live refs so WebSocket handlers always see current client ID & role.
  const roomRef = useRef<RoomState | null>(null);
  const myIdRef = useRef<string>('');
  roomRef.current = room;
  myIdRef.current = myClientId;

  const showNotice = useCallback((text: string) => {
    setNoticeMessage(text);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNoticeMessage(null);
      noticeTimerRef.current = null;
    }, 4000);
  }, []);

  const syncURLRoom = useCallback((roomCode: string | null) => {
    const url = new URL(window.location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const getMyCurrentRole = useCallback((): Role | null => {
    const r = roomRef.current;
    const id = myIdRef.current;
    if (!r || !id) return null;
    return r.participants.find((p) => p.id === id)?.role ?? null;
  }, []);

  useEffect(() => {
    const ws = new WSClient({
      onStatus: setConnectionStatus,
      onOpen: (isReconnect) => {
        if (!isReconnect) {
          const urlRoom = getInitialRoomCodeFromURL();
          if (urlRoom) {
            const token = getSavedSessionToken(urlRoom);
            if (token) {
              ws.setActiveRoom(urlRoom);
              ws.send({
                type: 'join_room',
                room_code: urlRoom,
                name: loadSavedNickname(),
                session_token: token,
              });
            }
          }
        }
      },
      onBinary: (buf: ArrayBuffer) => {
        const frame = decodeBinaryFrame(buf);
        if (!frame) return;
        const renderer = frame.slot === 0 ? leftRenderer : rightRenderer;
        renderer.enqueueBinary(frame);

        const myRole = getMyCurrentRole();
        const mySlot = myRole === 'drawer1' ? 0 : myRole === 'drawer2' ? 1 : -1;
        if (mySlot === frame.slot) {
          drawerSyncRef.current?.applyBinary(frame);
        }
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case 'hello':
            setClockOffsetMs(msg.server_now - Date.now());
            if (loadedBuildIdRef.current === null) {
              loadedBuildIdRef.current = msg.build_id;
            } else if (loadedBuildIdRef.current !== msg.build_id) {
              window.location.reload();
            }
            break;

          case 'welcome':
            myIdRef.current = msg.client_id;
            setMyClientId(msg.client_id);
            saveSessionToken(msg.room_code, msg.session_token);
            ws.setActiveRoom(msg.room_code);
            syncURLRoom(msg.room_code);
            setErrorMessage(null);
            break;

          case 'room_state':
            setClockOffsetMs(msg.server_now - Date.now());
            roomRef.current = msg;
            setRoom(msg);
            break;

          case 'canvas_meta': {
            const renderer = msg.slot === 0 ? leftRenderer : rightRenderer;
            renderer.enqueueMeta(msg);
            const myRole = getMyCurrentRole();
            const mySlot = myRole === 'drawer1' ? 0 : myRole === 'drawer2' ? 1 : -1;
            if (mySlot === msg.slot) {
              drawerSyncRef.current?.applyMeta(msg);
            }
            break;
          }

          case 'topic_updated':
            setRoom((prev) => (prev ? { ...prev, topic: msg.topic } : prev));
            showNotice(
              msg.topic
                ? `หัวข้อถูกอัปเดตเป็น “${msg.topic}” (โดย ${msg.updated_by})`
                : `หัวข้อถูกล้างออก (โดย ${msg.updated_by})`
            );
            break;

          case 'phase_changed':
            setClockOffsetMs(msg.server_now - Date.now());
            if (msg.phase === 'lobby' || msg.phase === 'drawing') {
              if (msg.phase === 'lobby') {
                leftRenderer.reset();
                rightRenderer.reset();
              }
            }
            if (msg.reason) {
              showNotice(msg.reason);
            }
            setRoom((prev) =>
              prev
                ? {
                    ...prev,
                    phase: msg.phase,
                    countdown_ends_at: msg.countdown_ends_at,
                  }
                : prev
            );
            break;

          case 'pong':
            if (msg.t) {
              const rtt = Date.now() - msg.t;
              setClockOffsetMs(msg.server_now - (msg.t + rtt / 2));
            }
            break;

          case 'error_msg':
            if (msg.code === 'ROOM_NOT_FOUND') {
              const urlRoom = getInitialRoomCodeFromURL();
              if (urlRoom) {
                clearSessionToken(urlRoom);
              }
              ws.setActiveRoom(null);
            }
            setErrorMessage(msg.message);
            break;
        }
      },
    });

    clientRef.current = ws;
    ws.connect();

    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      ws.disconnect();
      clientRef.current = null;
    };
  }, [getMyCurrentRole, leftRenderer, rightRenderer, showNotice, syncURLRoom]);

  const sendControl = useCallback((msg: ClientMessage) => {
    clientRef.current?.send(msg);
  }, []);

  const sendBinary = useCallback((buf: ArrayBuffer) => {
    clientRef.current?.sendBinary(buf);
  }, []);

  const me = useMemo(() => {
    if (!room || !myClientId) return null;
    return room.participants.find((p) => p.id === myClientId) ?? null;
  }, [room, myClientId]);

  const handleCreateRoom = (name: string) => {
    saveNickname(name);
    leftRenderer.reset();
    rightRenderer.reset();
    clientRef.current?.send({ type: 'create_room', name });
  };

  const handleJoinRoom = (roomCode: string, name: string) => {
    saveNickname(name);
    leftRenderer.reset();
    rightRenderer.reset();
    const token = getSavedSessionToken(roomCode);
    clientRef.current?.send({
      type: 'join_room',
      room_code: roomCode,
      name,
      session_token: token || undefined,
    });
  };

  const handleLeaveRoom = () => {
    if (room) {
      clearSessionToken(room.room_code);
    }
    leftRenderer.reset();
    rightRenderer.reset();
    clientRef.current?.send({ type: 'leave_room' });
    clientRef.current?.setActiveRoom(null);
    roomRef.current = null;
    myIdRef.current = '';
    setRoom(null);
    setMyClientId('');
    setErrorMessage(null);
    setNoticeMessage(null);
    syncURLRoom(null);
  };

  const handleSelectRole = (role: Role) => {
    sendControl({ type: 'select_role', role });
  };

  const handleSetReady = (ready: boolean) => {
    sendControl({ type: 'set_ready', ready });
  };

  const handleSetTopic = (topic: string) => {
    sendControl({ type: 'set_topic', topic });
  };

  const handleSetPeek = (peeking: boolean) => {
    sendControl({ type: 'set_peek', peeking });
  };

  const handleSetMaxParticipants = (maxParticipants: number) => {
    sendControl({ type: 'set_max_participants', max_participants: maxParticipants });
  };

  const handleReturnToLobby = () => {
    sendControl({ type: 'return_to_lobby' });
  };

  if (!room) {
    return (
      <HomeView
        connectionStatus={connectionStatus}
        initialRoomCode={initialRoomCode}
        initialName={savedName}
        theme={theme}
        errorMessage={errorMessage}
        onToggleTheme={handleToggleTheme}
        onClearError={() => setErrorMessage(null)}
        onCreateRoom={handleCreateRoom}
        onJoinRoom={handleJoinRoom}
      />
    );
  }

  if (room.phase === 'drawing') {
    return (
      <StageShellView
        room={room}
        me={me}
        connectionStatus={connectionStatus}
        theme={theme}
        noticeMessage={noticeMessage}
        leftRenderer={leftRenderer}
        rightRenderer={rightRenderer}
        drawerSyncRef={drawerSyncRef}
        sendControl={sendControl}
        sendBinary={sendBinary}
        onToggleTheme={handleToggleTheme}
        onSetTopic={handleSetTopic}
        onSetPeek={handleSetPeek}
        onSetMaxParticipants={handleSetMaxParticipants}
        onReturnToLobby={handleReturnToLobby}
        onLeaveRoom={handleLeaveRoom}
      />
    );
  }

  return (
    <LobbyView
      room={room}
      me={me}
      clockOffsetMs={clockOffsetMs}
      theme={theme}
      errorMessage={errorMessage}
      noticeMessage={noticeMessage}
      onToggleTheme={handleToggleTheme}
      onClearError={() => setErrorMessage(null)}
      onSelectRole={handleSelectRole}
      onSetReady={handleSetReady}
      onSetTopic={handleSetTopic}
      onSetMaxParticipants={handleSetMaxParticipants}
      onLeaveRoom={handleLeaveRoom}
    />
  );
}

export default App;
