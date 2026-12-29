import { useEffect, useState } from 'react';

interface RoomCapacityControlProps {
  currentCount: number;
  maxParticipants: number; // 0 = unlimited
  isHost: boolean;
  dark?: boolean;
  onChange: (maxParticipants: number) => void;
}

const PRESETS = [
  { value: 0, label: 'ไม่จำกัด' },
  { value: 2, label: '2' },
  { value: 4, label: '4' },
  { value: 5, label: '5' },
  { value: 6, label: '6' },
  { value: 10, label: '10' },
];

export function RoomCapacityControl({
  currentCount,
  maxParticipants,
  isHost,
  dark = false,
  onChange,
}: RoomCapacityControlProps) {
  const [draft, setDraft] = useState(maxParticipants > 0 ? String(maxParticipants) : '');

  useEffect(() => {
    setDraft(maxParticipants > 0 ? String(maxParticipants) : '');
  }, [maxParticipants]);

  const summary =
    maxParticipants > 0
      ? `${currentCount}/${maxParticipants} คน`
      : `${currentCount} คน (ไม่จำกัด)`;

  const isFull = maxParticipants > 0 && currentCount >= maxParticipants;

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (trimmed === '' || trimmed === '0') {
      onChange(0);
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(2, Math.min(100, parsed));
    setDraft(String(clamped));
    onChange(clamped);
  };

  if (!isHost) {
    return (
      <div
        className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
          dark
            ? 'border-stone-700 bg-stone-800/70 text-stone-200'
            : 'border-stone-200 bg-white/90 text-stone-700'
        }`}
      >
        <span>จำนวนคนในห้อง</span>
        <span
          className={`rounded-full px-2.5 py-0.5 font-bold ${
            isFull
              ? 'bg-rose-100 text-rose-700'
              : dark
                ? 'bg-stone-700 text-amber-200'
                : 'bg-stone-100 text-stone-800'
          }`}
        >
          {summary}
          {isFull ? ' · เต็ม' : ''}
        </span>
      </div>
    );
  }

  return (
    <div
      className={`rounded-xl border px-3.5 py-2.5 text-xs ${
        dark
          ? 'border-stone-600/80 bg-stone-800/70 text-stone-200'
          : 'border-stone-200 bg-white/95 text-stone-700 shadow-xs'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span className="font-bold">
          จำกัดคนในห้อง{' '}
          <span className={`font-normal ${dark ? 'text-stone-400' : 'text-stone-500'}`}>
            (Host ปรับได้)
          </span>
        </span>
        <span
          className={`rounded-full px-2.5 py-0.5 font-bold ${
            isFull
              ? 'bg-rose-100 text-rose-700'
              : dark
                ? 'bg-stone-700 text-amber-200'
                : 'bg-amber-100 text-amber-900'
          }`}
        >
          {summary}
          {isFull ? ' · เต็ม' : ''}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {PRESETS.map(({ value, label }) => {
          const active = maxParticipants === value;
          return (
            <button
              key={value}
              type="button"
              onClick={() => onChange(value)}
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                active
                  ? 'border-amber-500 bg-amber-600 text-white'
                  : dark
                    ? 'border-stone-600 bg-stone-900/60 text-stone-200 hover:bg-stone-700'
                    : 'border-stone-300 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              {label}
            </button>
          );
        })}

        <form
          className="inline-flex items-center gap-1 ml-auto"
          onSubmit={(e) => {
            e.preventDefault();
            commitDraft();
          }}
        >
          <input
            type="number"
            min={2}
            max={100}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="2–100"
            aria-label="กำหนดจำนวนคนสูงสุดเอง"
            className={`w-16 rounded-lg border px-2 py-1 text-center font-mono text-xs focus:border-amber-500 focus:outline-none ${
              dark
                ? 'border-stone-600 bg-stone-900 text-stone-100'
                : 'border-stone-300 bg-white text-stone-800'
            }`}
          />
          <button
            type="submit"
            className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
              dark
                ? 'bg-stone-700 text-stone-100 hover:bg-stone-600'
                : 'bg-stone-800 text-white hover:bg-stone-900'
            }`}
          >
            ตั้ง
          </button>
        </form>
      </div>
    </div>
  );
}
