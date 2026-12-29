import { useState } from 'react';
import type { ConnectionStatus } from '../net/wsClient';

interface HomeViewProps {
  connectionStatus: ConnectionStatus;
  initialRoomCode: string;
  initialName: string;
  theme: 'light' | 'dark';
  errorMessage: string | null;
  onToggleTheme: () => void;
  onClearError: () => void;
  onCreateRoom: (name: string) => void;
  onJoinRoom: (roomCode: string, name: string) => void;
}

export function HomeView({
  connectionStatus,
  initialRoomCode,
  initialName,
  theme,
  errorMessage,
  onToggleTheme,
  onClearError,
  onCreateRoom,
  onJoinRoom,
}: HomeViewProps) {
  const isDark = theme === 'dark';
  const [name, setName] = useState(initialName);
  const [roomCode, setRoomCode] = useState(initialRoomCode.toUpperCase());

  const isConnected = connectionStatus === 'connected';

  const statusLabel =
    connectionStatus === 'connected'
      ? 'เชื่อมต่อเซิร์ฟเวอร์แล้ว'
      : connectionStatus === 'reconnecting'
        ? 'เชื่อมต่อไม่สำเร็จ กำลังลองใหม่...'
        : 'กำลังเชื่อมต่อ...';

  return (
    <div
      className={`min-h-screen flex flex-col items-center justify-center px-4 py-10 transition-colors ${
        isDark
          ? 'bg-gradient-to-b from-[#23211f] to-[#1a1816] text-stone-100'
          : 'bg-gradient-to-b from-[#faf7f2] to-[#efe9df] text-stone-800'
      }`}
    >
      <div className="w-full max-w-2xl">
        {/* Top theme toggle */}
        <div className="flex justify-end mb-3">
          <button
            type="button"
            onClick={onToggleTheme}
            className={`rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
              isDark
                ? 'border-stone-600 bg-stone-800 text-amber-200 hover:bg-stone-700'
                : 'border-stone-300 bg-white/90 text-stone-700 hover:bg-stone-100'
            }`}
          >
            {isDark ? 'โหมดสว่าง' : 'โหมดมืด'}
          </button>
        </div>

        {/* Header */}
        <div className="text-center mb-8">
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-medium shadow-xs mb-4 ${
              isDark
                ? 'border-stone-600 bg-stone-800/90 text-stone-300'
                : 'border-stone-200 bg-white/80 text-stone-600'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isConnected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
              }`}
            />
            {statusLabel}
          </div>
          <h1 className={`text-4xl sm:text-5xl font-extrabold tracking-tight ${isDark ? 'text-stone-100' : 'text-stone-800'}`}>
            วาดรูปชิล ๆ
          </h1>
          <p className={`mt-3 text-base sm:text-lg ${isDark ? 'text-stone-300' : 'text-stone-600'}`}>
            ชวนเพื่อนมานั่งวาดรูป 2 ฝั่งพร้อมกัน ไม่มีตัดสินแพ้ชนะ ผู้ชมดูสดได้เรียลไทม์
          </p>
        </div>

        {/* Nickname card */}
        <div
          className={`rounded-2xl border p-5 shadow-sm mb-5 ${
            isDark ? 'border-stone-700 bg-[#2d2b29]' : 'border-stone-200/80 bg-white/90'
          }`}
        >
          <label
            htmlFor="nickname-input"
            className={`block text-sm font-semibold mb-2 ${isDark ? 'text-stone-200' : 'text-stone-700'}`}
          >
            ชื่อเล่นของคุณ <span className="font-normal text-stone-400">(ไม่กรอกก็ได้)</span>
          </label>
          <input
            id="nickname-input"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={24}
            placeholder="ถ้าไม่กรอก ระบบตั้งเป็น ผู้วาด 1 / ผู้วาด 2 / ผู้ชม ให้อัตโนมัติ"
            className={`w-full rounded-xl border px-4 py-2.5 text-base placeholder:text-stone-400 focus:border-amber-500 focus:outline-none ${
              isDark
                ? 'border-stone-600 bg-stone-800 text-stone-100 focus:bg-stone-900'
                : 'border-stone-300 bg-stone-50/70 text-stone-800 focus:bg-white'
            }`}
          />
        </div>

        {/* Error banner */}
        {errorMessage && (
          <div className="mb-5 flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={onClearError}
              className="shrink-0 text-rose-500 hover:text-rose-700 font-semibold cursor-pointer"
            >
              ปิด
            </button>
          </div>
        )}

        {/* Primary actions */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Create Room */}
          <div
            className={`flex flex-col justify-between rounded-2xl border p-6 shadow-sm ${
              isDark ? 'border-amber-700/60 bg-[#2d2b29]' : 'border-amber-200 bg-white'
            }`}
          >
            <div>
              <h2 className={`text-xl font-bold ${isDark ? 'text-stone-100' : 'text-stone-800'}`}>สร้างห้องใหม่</h2>
              <p className={`mt-1.5 text-sm ${isDark ? 'text-stone-300' : 'text-stone-600'}`}>
                สุ่มรหัสห้อง 6 ตัวอักษร พร้อมลิงก์เชิญส่งให้เพื่อน คุณจะเป็นเจ้าของห้อง (Host)
              </p>
            </div>
            <button
              type="button"
              disabled={!isConnected}
              onClick={() => {
                onClearError();
                onCreateRoom(name.trim());
              }}
              className="mt-6 w-full rounded-xl bg-amber-600 px-5 py-3 text-base font-bold text-white shadow-sm hover:bg-amber-700 disabled:bg-stone-500/40 disabled:cursor-not-allowed transition cursor-pointer"
            >
              สร้างห้อง
            </button>
          </div>

          {/* Join Room */}
          <form
            className={`flex flex-col justify-between rounded-2xl border p-6 shadow-sm ${
              isDark ? 'border-stone-700 bg-[#2d2b29]' : 'border-stone-200 bg-white'
            }`}
            onSubmit={(e) => {
              e.preventDefault();
              onClearError();
              onJoinRoom(roomCode.trim().toUpperCase(), name.trim());
            }}
          >
            <div>
              <h2 className={`text-xl font-bold ${isDark ? 'text-stone-100' : 'text-stone-800'}`}>เข้าร่วมห้อง</h2>
              <p className={`mt-1.5 text-sm ${isDark ? 'text-stone-300' : 'text-stone-600'}`}>
                กรอกรหัสห้องจากเพื่อน (ถ้าห้องเริ่มวาดไปแล้ว จะเข้าเป็น <b>ผู้ชม</b> อัตโนมัติ)
              </p>
              <input
                type="text"
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                maxLength={8}
                placeholder="เช่น K7M4XP"
                aria-label="รหัสห้อง"
                className={`mt-3 w-full rounded-xl border px-4 py-2.5 text-center text-lg font-bold tracking-[0.22em] placeholder:tracking-normal placeholder:font-normal placeholder:text-stone-400 focus:border-teal-500 focus:outline-none uppercase ${
                  isDark
                    ? 'border-stone-600 bg-stone-800 text-stone-100 focus:bg-stone-900'
                    : 'border-stone-300 bg-stone-50 text-stone-800 focus:bg-white'
                }`}
              />
            </div>
            <button
              type="submit"
              disabled={!isConnected || roomCode.trim().length === 0}
              className="mt-4 w-full rounded-xl bg-teal-700 px-5 py-3 text-base font-bold text-white shadow-sm hover:bg-teal-800 disabled:bg-stone-500/40 disabled:cursor-not-allowed transition cursor-pointer"
            >
              เข้าร่วมห้อง
            </button>
          </form>
        </div>

        <p className={`mt-6 text-center text-xs ${isDark ? 'text-stone-400' : 'text-stone-500'}`}>
          รองรับคอมพิวเตอร์ แท็บเล็ต และมือถือ
        </p>
      </div>
    </div>
  );
}
