import { useEffect, useState } from 'react';
import { pickRandomTopic } from '../utils/prompts';

interface TopicBarProps {
  topic: string;
  isHost: boolean;
  compact?: boolean;
  onSaveTopic: (topic: string) => void;
}

export function TopicBar({ topic, isHost, compact = false, onSaveTopic }: TopicBarProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(topic);

  useEffect(() => {
    if (!editing) {
      setDraft(topic);
    }
  }, [topic, editing]);

  const handleSave = () => {
    onSaveTopic(draft.trim());
    setEditing(false);
  };

  const handleRandom = () => {
    const next = pickRandomTopic(editing ? draft : topic);
    setDraft(next);
    if (!editing) {
      onSaveTopic(next);
    }
  };

  if (compact) {
    return (
      <div className="flex items-center gap-2 min-w-0">
        {editing && isHost ? (
          <form
            className="flex items-center gap-1.5 min-w-0"
            onSubmit={(e) => {
              e.preventDefault();
              handleSave();
            }}
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={80}
              placeholder="พิมพ์หัวข้อวาดรูป..."
              autoFocus
              className="w-40 sm:w-56 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-sm text-stone-800 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleRandom}
              title="สุ่มหัวข้อ"
              className="rounded-lg border border-stone-200 bg-stone-100 px-2 py-1 text-xs font-medium text-stone-700 hover:bg-stone-200 transition cursor-pointer"
            >
              สุ่ม
            </button>
            <button
              type="submit"
              className="rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-700 transition cursor-pointer"
            >
              บันทึก
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(topic);
                setEditing(false);
              }}
              className="rounded-lg px-2 py-1 text-xs text-stone-500 hover:bg-stone-100 transition cursor-pointer"
            >
              ยกเลิก
            </button>
          </form>
        ) : (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold uppercase tracking-wide text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full shrink-0">
              หัวข้อ
            </span>
            <span className="truncate text-sm font-semibold text-stone-800">
              {topic || 'ยังไม่ได้ตั้งหัวข้อ'}
            </span>
            {isHost && (
              <button
                type="button"
                onClick={() => {
                  setDraft(topic);
                  setEditing(true);
                }}
                className="shrink-0 rounded-lg border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100 transition cursor-pointer"
              >
                แก้ไข
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-amber-200/80 bg-white/90 p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 bg-amber-100 px-2.5 py-1 rounded-full">
          หัวข้อวาดรูป
        </span>
        {isHost && !editing && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRandom}
              className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-1 text-xs font-medium text-stone-700 hover:bg-stone-100 transition cursor-pointer"
            >
              สุ่มหัวข้อ
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(topic);
                setEditing(true);
              }}
              className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-700 transition cursor-pointer"
            >
              {topic ? 'แก้ไขหัวข้อ' : 'ตั้งหัวข้อ'}
            </button>
          </div>
        )}
      </div>

      {editing && isHost ? (
        <form
          className="flex flex-col sm:flex-row gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={80}
            placeholder="เช่น แมวกินราเมง, บ้านในฝัน..."
            autoFocus
            className="flex-1 rounded-xl border border-amber-300 bg-amber-50/30 px-3.5 py-2 text-base text-stone-800 focus:border-amber-500 focus:bg-white focus:outline-none"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRandom}
              className="rounded-xl border border-stone-200 bg-stone-100 px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-200 transition cursor-pointer"
            >
              สุ่ม
            </button>
            <button
              type="submit"
              className="rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 transition cursor-pointer"
            >
              บันทึก
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(topic);
                setEditing(false);
              }}
              className="rounded-xl px-3 py-2 text-sm font-medium text-stone-500 hover:bg-stone-100 transition cursor-pointer"
            >
              ยกเลิก
            </button>
          </div>
        </form>
      ) : (
        <p className="text-lg sm:text-xl font-bold text-stone-800 break-words">
          {topic || (
            <span className="font-normal text-stone-400">
              {isHost
                ? 'ยังไม่ได้ตั้งหัวข้อ — กด “ตั้งหัวข้อ” หรือ “สุ่มหัวข้อ” ได้ตลอดเวลา'
                : 'รอเจ้าของห้องตั้งหัวข้อวาดรูป (เริ่มวาดไปก่อนหรือแก้ทีหลังก็ได้)'}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
