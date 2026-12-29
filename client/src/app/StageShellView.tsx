import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  type ClientMessage,
  type DrawerSlot,
  type Participant,
  type RoomState,
} from '../net/protocol';
import type { ConnectionStatus } from '../net/wsClient';
import type { RemoteCanvasRenderer } from '../canvas/spectator';
import { copyToClipboard } from '../utils/clipboard';
import { TopicBar } from '../components/TopicBar';
import { RoomCapacityControl } from '../components/RoomCapacityControl';
import { DrawerWorkspace, type DrawerSyncHandle } from './DrawerWorkspace';
import { SpectatorWorkspace } from './SpectatorWorkspace';

interface StageShellViewProps {
  room: RoomState;
  me: Participant | null;
  connectionStatus: ConnectionStatus;
  theme: 'light' | 'dark';
  noticeMessage: string | null;
  leftRenderer: RemoteCanvasRenderer;
  rightRenderer: RemoteCanvasRenderer;
  drawerSyncRef: RefObject<DrawerSyncHandle | null>;
  sendControl: (msg: ClientMessage) => void;
  sendBinary: (buf: ArrayBuffer) => void;
  onToggleTheme: () => void;
  onSetTopic: (topic: string) => void;
  onSetPeek: (peeking: boolean) => void;
  onSetMaxParticipants: (maxParticipants: number) => void;
  onReturnToLobby: () => void;
  onLeaveRoom: () => void;
}

export function StageShellView({
  room,
  me,
  connectionStatus,
  theme,
  noticeMessage,
  leftRenderer,
  rightRenderer,
  drawerSyncRef,
  sendControl,
  sendBinary,
  onToggleTheme,
  onSetTopic,
  onSetPeek,
  onSetMaxParticipants,
  onReturnToLobby,
  onLeaveRoom,
}: StageShellViewProps) {
  const isDark = theme === 'dark';
  const [copiedLink, setCopiedLink] = useState(false);
  const [isPortraitMobile, setIsPortraitMobile] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [capacityOpen, setCapacityOpen] = useState(false);
  const peekCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const isHost = Boolean(me?.is_host);
  const isDrawer = me?.role === 'drawer1' || me?.role === 'drawer2';
  const mySlot: DrawerSlot = me?.role === 'drawer2' ? 1 : 0;
  const drawer1 = room.participants.find((p) => p.role === 'drawer1') ?? null;
  const drawer2 = room.participants.find((p) => p.role === 'drawer2') ?? null;
  const spectatorCount = room.participants.filter((p) => p.role === 'spectator').length;
  const otherDrawer = me?.role === 'drawer1' ? drawer2 : drawer1;
  const otherRenderer = me?.role === 'drawer1' ? rightRenderer : leftRenderer;

  useEffect(() => {
    const checkOrientation = () => {
      const portrait = window.innerHeight > window.innerWidth;
      const smallScreen = window.innerWidth < 768;
      setIsPortraitMobile(portrait && smallScreen);
    };
    checkOrientation();
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);
    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Attach/detach live Peek PiP canvas to the other drawer's RemoteCanvasRenderer.
  useEffect(() => {
    if (isDrawer && me?.peeking && peekCanvasRef.current) {
      otherRenderer.attach(peekCanvasRef.current);
      return () => {
        otherRenderer.attach(null);
      };
    }
    return undefined;
  }, [isDrawer, me?.peeking, otherRenderer]);

  const handleCopyInvite = async () => {
    const url = `${window.location.origin}/?room=${encodeURIComponent(room.room_code)}`;
    if (await copyToClipboard(url)) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        const orientation = screen.orientation as ScreenOrientation & {
          lock?: (mode: string) => Promise<void>;
        };
        if (orientation?.lock) {
          try {
            await orientation.lock('landscape');
          } catch {
            // iOS Safari & desktop browsers may decline orientation lock gracefully.
          }
        }
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial.
    }
  };

  // Warn active drawers before accidentally closing or navigating away from the tab.
  useEffect(() => {
    if (!isDrawer) return undefined;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDrawer]);

  const handleReturnClick = () => {
    if (
      window.confirm(
        'ต้องการพาทุกคนกลับห้องรอ (เริ่มรอบใหม่) ใช่ไหม?\nแนะนำให้ผู้วาดกดบันทึก PNG เก็บไว้ก่อนหากต้องการเก็บภาพ'
      )
    ) {
      onReturnToLobby();
    }
  };

  const handleLeaveClick = () => {
    if (isDrawer) {
      if (
        !window.confirm(
          'ต้องการออกจากห้องวาดรูปใช่ไหม?\nแนะนำให้กดบันทึก PNG เก็บไว้ก่อนหากต้องการเก็บภาพ'
        )
      ) {
        return;
      }
    }
    onLeaveRoom();
  };

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#3a3835] text-stone-100">
      {/* Reconnecting grace banner */}
      {connectionStatus !== 'connected' && (
        <div className="shrink-0 bg-amber-500 text-stone-950 px-3 py-1 text-center text-xs font-semibold">
          การเชื่อมต่อสะดุด กำลังต่อกลับอัตโนมัติ (ช่องผู้วาดถูกจองไว้ให้ชั่วคราว)...
        </div>
      )}

      {/* Compact Top Bar (hidden on mobile for Drawers, which use their slim single-row header) */}
      <header
        className={`${
          isDrawer ? 'hidden lg:flex' : 'flex'
        } shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 sm:px-4 transition-colors ${
          isDark
            ? 'bg-[#252321] text-stone-100 border-stone-700'
            : 'bg-[#faf7f2] text-stone-800 border-stone-300'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <TopicBar
            topic={room.topic}
            isHost={isHost}
            compact
            onSaveTopic={onSetTopic}
          />
          {noticeMessage && (
            <span className="hidden lg:inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900 shrink-0">
              {noticeMessage}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <span
            className={`hidden sm:inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              connectionStatus === 'connected'
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connectionStatus === 'connected' ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
              }`}
            />
            {connectionStatus === 'connected' ? 'ออนไลน์' : 'กำลังต่อกลับ'}
          </span>

          <button
            type="button"
            onClick={() => void handleCopyInvite()}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-100 transition cursor-pointer"
          >
            {copiedLink ? 'คัดลอกแล้ว!' : `รหัส ${room.room_code}`}
          </button>

          <div className="relative hidden md:inline-flex">
            {isHost ? (
              <button
                type="button"
                onClick={() => setCapacityOpen((v) => !v)}
                title="ปรับจำนวนคนสูงสุดในห้อง"
                className="rounded-lg bg-stone-200 px-2 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-300 transition cursor-pointer"
              >
                {room.max_participants > 0
                  ? `คน ${room.participants.length}/${room.max_participants}`
                  : `คน ${room.participants.length} (∞)`}{' '}
                · ชม {spectatorCount}
              </button>
            ) : (
              <span className="inline-flex rounded-lg bg-stone-200 px-2 py-1 text-xs font-semibold text-stone-700">
                {room.max_participants > 0
                  ? `คน ${room.participants.length}/${room.max_participants}`
                  : `คน ${room.participants.length}`}{' '}
                · ชม {spectatorCount}
              </span>
            )}
            {isHost && capacityOpen && (
              <div className="absolute right-0 top-9 z-50 w-72 shadow-2xl rounded-xl">
                <RoomCapacityControl
                  currentCount={room.participants.length}
                  maxParticipants={room.max_participants}
                  isHost={isHost}
                  dark={isDark}
                  onChange={onSetMaxParticipants}
                />
              </div>
            )}
          </div>

          {isDrawer && (
            <button
              type="button"
              onClick={() => onSetPeek(!me?.peeking)}
              className={`rounded-lg px-2.5 py-1 text-xs font-bold transition cursor-pointer ${
                me?.peeking
                  ? 'bg-teal-700 text-white hover:bg-teal-800'
                  : 'border border-teal-700/40 bg-teal-50 text-teal-800 hover:bg-teal-100'
              }`}
            >
              {me?.peeking ? 'ปิดดูอีกฝั่ง' : 'ดูอีกฝั่ง'}
            </button>
          )}

          {!isDrawer && (
            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-100 transition cursor-pointer"
            >
              {isFullscreen ? 'ออกเต็มจอ' : 'เต็มจอ'}
            </button>
          )}

          {isHost && (
            <button
              type="button"
              onClick={handleReturnClick}
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 transition cursor-pointer"
            >
              กลับห้องรอ
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            title="สลับธีมสว่าง/มืด"
            className={`rounded-lg border px-2 py-1 text-xs font-semibold transition cursor-pointer ${
              isDark
                ? 'border-stone-600 bg-stone-800 text-amber-200 hover:bg-stone-700'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            {isDark ? 'สว่าง' : 'มืด'}
          </button>

          <button
            type="button"
            onClick={handleLeaveClick}
            className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 transition cursor-pointer"
          >
            ออก
          </button>
        </div>
      </header>

      {/* Main Content */}
      {isDrawer ? (
        <div className="relative flex-1 min-h-0 flex flex-col">
          <DrawerWorkspace
            ref={drawerSyncRef}
            roomCode={room.room_code}
            topic={room.topic}
            isHost={isHost}
            spectatorCount={spectatorCount}
            participantCount={room.participants.length}
            maxParticipants={room.max_participants}
            drawerName={me?.name ?? ''}
            role={me?.role ?? 'drawer1'}
            slot={mySlot}
            isPeeking={Boolean(me?.peeking)}
            theme={theme}
            otherDrawer={otherDrawer}
            sendControl={sendControl}
            sendBinary={sendBinary}
            onSetTopic={onSetTopic}
            onSetPeek={onSetPeek}
            onSetMaxParticipants={onSetMaxParticipants}
            onToggleTheme={onToggleTheme}
            onReturnToLobby={handleReturnClick}
            onLeaveRoom={handleLeaveClick}
          />

          {/* Live Peek PiP Panel */}
          {me?.peeking && (
            <aside className="fixed bottom-16 lg:bottom-10 left-4 lg:left-24 z-30 w-40 sm:w-52 rounded-xl border border-stone-500 bg-[#2d2b29]/95 p-2 shadow-2xl backdrop-blur-xs">
              <div className="flex items-center justify-between gap-2 mb-1.5 px-0.5">
                <span className="text-[11px] font-semibold text-stone-200 truncate">
                  ดูอีกฝั่ง: {otherDrawer?.name ?? '—'}
                </span>
                <button
                  type="button"
                  onClick={() => onSetPeek(false)}
                  className="text-[11px] text-stone-400 hover:text-white cursor-pointer"
                >
                  ปิด
                </button>
              </div>
              <canvas
                ref={peekCanvasRef}
                width={CANVAS_WIDTH}
                height={CANVAS_HEIGHT}
                className="w-full aspect-[4/5] rounded-[3px] bg-white shadow-inner"
              />
            </aside>
          )}
        </div>
      ) : (
        <SpectatorWorkspace
          room={room}
          leftRenderer={leftRenderer}
          rightRenderer={rightRenderer}
          isPortraitMobile={isPortraitMobile}
          onRequestLandscapeFullscreen={() => void handleToggleFullscreen()}
        />
      )}
    </div>
  );
}
