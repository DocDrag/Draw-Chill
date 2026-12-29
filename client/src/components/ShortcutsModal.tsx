import { SHORTCUT_ITEMS } from '../canvas/tools';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/65 px-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-stone-600 bg-[#2d2b29] p-5 text-stone-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-bold">คีย์ลัดและการควบคุม</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-stone-700 px-2.5 py-1 text-xs font-semibold text-stone-200 hover:bg-stone-600 cursor-pointer"
          >
            ปิด
          </button>
        </div>
        <p className="text-[11px] text-stone-400 mb-3">
          คีย์ลัดทั้งหมดทำงานได้ทั้งแป้นภาษาไทยและภาษาอังกฤษ
        </p>
        <div className="divide-y divide-stone-700/80 max-h-[65vh] overflow-y-auto pr-1">
          {SHORTCUT_ITEMS.map((item) => (
            <div key={item.keys} className="flex items-center justify-between gap-3 py-2 text-xs">
              <span className="text-stone-200">{item.label}</span>
              <kbd className="shrink-0 rounded-md border border-stone-500 bg-stone-800 px-2 py-0.5 font-mono text-[11px] text-amber-200">
                {item.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
