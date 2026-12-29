import { useEffect, useState } from 'react';
import type { Participant, Role, RoomState } from '../net/protocol';
import { copyToClipboard } from '../utils/clipboard';
import { TopicBar } from '../components/TopicBar';
import { RoomCapacityControl } from '../components/RoomCapacityControl';

interface LobbyViewProps {
  room: RoomState;
  me: Participant | null;
  clockOffsetMs: number;
  theme: 'light' | 'dark';
  errorMessage: string | null;
  noticeMessage: string | null;
  onToggleTheme: () => void;
  onClearError: () => void;
  onSelectRole: (role: Role) => void;
  onSetReady: (ready: boolean) => void;
  onSetTopic: (topic: string) => void;
  onSetMaxParticipants: (maxParticipants: number) => void;
  onLeaveRoom: () => void;
}

export function LobbyView({
  room,
  me,
  clockOffsetMs,
  theme,
  errorMessage,
  noticeMessage,
  onToggleTheme,
  onClearError,
  onSelectRole,
  onSetReady,
  onSetTopic,
  onSetMaxParticipants,
  onLeaveRoom,
}: LobbyViewProps) {
  const isDark = theme === 'dark';
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [countdownNum, setCountdownNum] = useState<number>(3);

  const isHost = Boolean(me?.is_host);
  const drawer1 = room.participants.find((p) => p.role === 'drawer1') ?? null;
  const drawer2 = room.participants.find((p) => p.role === 'drawer2') ?? null;
  const spectators = room.participants.filter((p) => p.role === 'spectator');

  useEffect(() => {
    if (room.phase !== 'countdown' || !room.countdown_ends_at) {
      return;
    }
    const update = () => {
      const serverNow = Date.now() + clockOffsetMs;
      const remainMs = room.countdown_ends_at - serverNow;
      const num = Math.max(1, Math.min(3, Math.ceil(remainMs / 1000)));
      setCountdownNum(num);
    };
    update();
    const timer = window.setInterval(update, 80);
    return () => window.clearInterval(timer);
  }, [room.phase, room.countdown_ends_at, clockOffsetMs]);

  const handleCopy = async (kind: 'code' | 'link') => {
    const text =
      kind === 'code'
        ? room.room_code
        : `${window.location.origin}/?room=${encodeURIComponent(room.room_code)}`;
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedType(kind);
      window.setTimeout(() => setCopiedType(null), 1800);
    }
  };

  const renderDrawerCard = (role: 'drawer1' | 'drawer2', label: string, occupant: Participant | null) => {
    const isMe = occupant !== null && occupant.id === me?.id;
    const isTakenByOther = occupant !== null && !isMe;
    const accent =
      role === 'drawer1'
        ? {
            ring: isMe ? 'border-amber-500 bg-amber-50/40' : 'border-stone-200 bg-white',
            badge: 'bg-amber-100 text-amber-800',
            btn: 'bg-amber-600 hover:bg-amber-700 text-white',
          }
        : {
            ring: isMe ? 'border-teal-600 bg-teal-50/40' : 'border-stone-200 bg-white',
            badge: 'bg-teal-100 text-teal-800',
            btn: 'bg-teal-700 hover:bg-teal-800 text-white',
          };

    return (
      <div className={`flex flex-col justify-between rounded-2xl border-2 p-5 shadow-sm transition ${accent.ring}`}>
        <div>
          <div className="flex items-center justify-between gap-2 mb-3">
            <span className={`rounded-full px-3 py-1 text-xs font-bold ${accent.badge}`}>
              {label}
            </span>
            {occupant ? (
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  occupant.ready
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-stone-100 text-stone-600'
                }`}
              >
                {occupant.ready ? 'พร้อมแล้ว!' : 'ยังไม่พร้อม'}
              </span>
            ) : (
              <span className="text-xs font-medium text-stone-400">ว่างอยู่</span>
            )}
          </div>

          {occupant ? (
            <div className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xl font-bold text-stone-800 break-words">
                  {occupant.name}
                </span>
                {isMe && (
                  <span className="rounded-md bg-stone-800 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                    คุณ
                  </span>
                )}
                {occupant.is_host && (
                  <span className="rounded-md bg-amber-200 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                    Host
                  </span>
                )}
              </div>
              {!occupant.connected && (
                <p className="mt-1 text-xs text-rose-600 font-medium">
                  กำลังต่อกลับ...
                </p>
              )}
            </div>
          ) : (
            <div className="py-5 text-center text-sm text-stone-400 border border-dashed border-stone-200 rounded-xl my-1">
              ยังไม่มีผู้วาดช่องนี้
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-col gap-2">
          {!occupant && (
            <button
              type="button"
              onClick={() => onSelectRole(role)}
              className={`w-full rounded-xl px-4 py-2.5 text-sm font-bold transition cursor-pointer ${accent.btn}`}
            >
              เลือกเป็น{label}
            </button>
          )}
          {isMe && (
            <>
              <button
                type="button"
                onClick={() => onSetReady(!occupant.ready)}
                className={`w-full rounded-xl px-4 py-2.5 text-sm font-bold transition cursor-pointer ${
                  occupant.ready
                    ? 'bg-stone-200 text-stone-800 hover:bg-stone-300'
                    : 'bg-emerald-600 text-white hover:bg-emerald-700'
                }`}
              >
                {occupant.ready ? 'ยกเลิกเตรียมพร้อม' : 'เตรียมพร้อม!'}
              </button>
              <button
                type="button"
                onClick={() => onSelectRole('spectator')}
                className="w-full rounded-xl border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-100 transition cursor-pointer"
              >
                สลับกลับเป็นผู้ชม
              </button>
            </>
          )}
          {isTakenByOther && (
            <button
              type="button"
              disabled
              className="w-full rounded-xl bg-stone-100 px-4 py-2.5 text-sm font-semibold text-stone-400 cursor-not-allowed"
            >
              มีคนจองแล้ว
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      className={`min-h-screen px-4 py-6 sm:py-8 transition-colors ${
        isDark
          ? 'bg-gradient-to-b from-[#23211f] to-[#1a1816] text-stone-100'
          : 'bg-gradient-to-b from-[#faf7f2] to-[#efe9df] text-stone-800'
      }`}
    >
      <div className="mx-auto w-full max-w-4xl">
        {/* Top bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className={`text-lg font-extrabold ${isDark ? 'text-stone-100' : 'text-stone-800'}`}>
              ห้องรอ (Lobby)
            </span>
            <div className="flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-1.5 shadow-xs">
              <span className="text-xs text-stone-500">รหัสห้อง</span>
              <span className="font-mono text-base font-extrabold tracking-widest text-stone-900">
                {room.room_code}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy('code')}
              className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 transition cursor-pointer"
            >
              {copiedType === 'code' ? 'คัดลอกแล้ว!' : 'คัดลอกรหัส'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopy('link')}
              className="rounded-xl bg-stone-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-900 transition cursor-pointer"
            >
              {copiedType === 'link' ? 'คัดลอกลิงก์แล้ว!' : 'คัดลอกลิงก์เชิญ'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                isDark
                  ? 'border-stone-600 bg-stone-800 text-amber-200 hover:bg-stone-700'
                  : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
              }`}
            >
              {isDark ? 'โหมดสว่าง' : 'โหมดมืด'}
            </button>
            <button
              type="button"
              onClick={onLeaveRoom}
              className="rounded-xl border border-rose-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 transition cursor-pointer"
            >
              ออกจากห้อง
            </button>
          </div>
        </header>

        {/* Alerts */}
        {errorMessage && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-800">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={onClearError}
              className="text-xs font-semibold text-rose-600 hover:text-rose-800 cursor-pointer"
            >
              ปิด
            </button>
          </div>
        )}
        {noticeMessage && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
            {noticeMessage}
          </div>
        )}

        {/* Topic */}
        <div className="mb-3">
          <TopicBar
            topic={room.topic}
            isHost={isHost}
            onSaveTopic={onSetTopic}
          />
        </div>

        {/* Room capacity control (Host configurable; read-only for guests) */}
        <div className="mb-5">
          <RoomCapacityControl
            currentCount={room.participants.length}
            maxParticipants={room.max_participants}
            isHost={isHost}
            dark={isDark}
            onChange={onSetMaxParticipants}
          />
        </div>

        {/* Role cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {renderDrawerCard('drawer1', 'ผู้วาด 1', drawer1)}
          {renderDrawerCard('drawer2', 'ผู้วาด 2', drawer2)}

          {/* Spectators Card */}
          <div
            className={`flex flex-col justify-between rounded-2xl border-2 p-5 shadow-sm transition ${
              me?.role === 'spectator'
                ? 'border-stone-700 bg-stone-50'
                : 'border-stone-200 bg-white'
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="rounded-full bg-stone-200 px-3 py-1 text-xs font-bold text-stone-700">
                  ผู้ชม
                </span>
                <span className="text-xs font-semibold text-stone-500">
                  {spectators.length} คน
                </span>
              </div>

              {spectators.length === 0 ? (
                <div className="py-5 text-center text-sm text-stone-400 border border-dashed border-stone-200 rounded-xl my-1">
                  ยังไม่มีผู้ชม
                </div>
              ) : (
                <ul className="flex flex-wrap gap-1.5 py-2">
                  {spectators.map((sp) => (
                    <li
                      key={sp.id}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
                        sp.id === me?.id
                          ? 'bg-stone-800 text-white'
                          : 'bg-stone-100 text-stone-700'
                      }`}
                    >
                      <span>{sp.name}</span>
                      {sp.is_host && (
                        <span className="rounded bg-amber-300 px-1 text-[10px] font-bold text-stone-900">
                          Host
                        </span>
                      )}
                      {!sp.connected && <span className="text-rose-400">•</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-4">
              {me?.role === 'spectator' ? (
                <p className="text-center text-xs text-stone-500 py-2">
                  คุณอยู่ในฝั่งผู้ชม — เลือกเป็นผู้วาดได้ถ้ายังมีช่องว่าง
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelectRole('spectator')}
                  className="w-full rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-sm font-semibold text-stone-700 hover:bg-stone-100 transition cursor-pointer"
                >
                  ย้ายไปเป็นผู้ชม
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Status hint */}
        <p className={`mt-5 text-center text-sm ${isDark ? 'text-stone-300' : 'text-stone-600'}`}>
          {drawer1?.ready && drawer2?.ready
            ? 'ครบทั้งสองฝั่งแล้ว กำลังเริ่ม...'
            : 'เมื่อทั้ง ผู้วาด 1 และ ผู้วาด 2 กด “เตรียมพร้อม!” ครบทั้งคู่ ระบบจะนับถอยหลัง 3 → 2 → 1 แล้วเริ่มทันที'}
        </p>
      </div>

      {/* Server-synced Countdown Overlay */}
      {room.phase === 'countdown' && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-stone-900/65 backdrop-blur-xs px-4">
          <p className="text-lg font-semibold text-amber-200 mb-2">เตรียมปากกาให้พร้อม!</p>
          <div className="text-8xl sm:text-9xl font-black text-white drop-shadow-lg tabular-nums">
            {countdownNum}
          </div>
          {room.topic && (
            <p className="mt-4 rounded-full bg-white/15 px-5 py-1.5 text-base font-semibold text-white">
              หัวข้อ: {room.topic}
            </p>
          )}
          {(me?.role === 'drawer1' || me?.role === 'drawer2') && (
            <button
              type="button"
              onClick={() => onSetReady(false)}
              className="mt-8 rounded-xl border border-white/40 bg-white/15 px-5 py-2.5 text-sm font-semibold text-white hover:bg-white/25 transition cursor-pointer"
            >
              ยกเลิกเตรียมพร้อม
            </button>
          )}
        </div>
      )}
    </div>
  );
}
