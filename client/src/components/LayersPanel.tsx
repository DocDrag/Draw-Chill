import { useRef, useState } from 'react';
import { MAX_LAYERS } from '../net/protocol';
import type { LayerInfo } from '../canvas/engine';
import {
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconLock,
  IconMerge,
  IconPlus,
  IconTrash,
} from './Icons';

interface LayersPanelProps {
  layers: LayerInfo[]; // bottom-to-top
  activeLayerId: number;
  backgroundColor: string;
  primaryColor: string;
  fillHeight?: boolean;
  onSelectLayer: (id: number) => void;
  onAddLayer: () => void;
  onDuplicateLayer: (id: number) => void;
  onDeleteLayer: (id: number) => void;
  onMoveLayer: (id: number, dir: 'up' | 'down') => void;
  onReorderLayers: (newBottomToTopIds: number[]) => void;
  onUpdateLayer: (
    id: number,
    patch: { name?: string; visible?: boolean; opacityPct?: number; alphaLock?: boolean },
    options?: { recordHistory?: boolean; beforeOpacityPct?: number }
  ) => void;
  onMergeDown: (id: number) => void;
  onChangeBackground: (hex: string) => void;
}

const BG_SWATCHES = ['#FFFFFF', '#FAF6EE', '#E7E5E4', '#FDE68A', '#DBEAFE', '#1C1917'];

export function LayersPanel({
  layers,
  activeLayerId,
  backgroundColor,
  primaryColor,
  fillHeight = false,
  onSelectLayer,
  onAddLayer,
  onDuplicateLayer,
  onDeleteLayer,
  onMoveLayer,
  onReorderLayers,
  onUpdateLayer,
  onMergeDown,
  onChangeBackground,
}: LayersPanelProps) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [draggedId, setDraggedId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const opacityStartRef = useRef<number | null>(null);

  const activeLayer = layers.find((l) => l.id === activeLayerId) ?? layers[layers.length - 1];
  const activeBottomIdx = activeLayer ? layers.findIndex((l) => l.id === activeLayer.id) : -1;
  const displayOrder = [...layers].reverse(); // top-to-bottom

  const startRename = (layer: LayerInfo) => {
    setEditingId(layer.id);
    setNameDraft(layer.name);
  };

  const commitRename = (id: number) => {
    const trimmed = nameDraft.trim();
    if (trimmed) {
      onUpdateLayer(id, { name: trimmed }, { recordHistory: true });
    }
    setEditingId(null);
  };

  const handleDropOnLayer = (targetId: number) => {
    if (draggedId === null || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    const order = layers.map((l) => l.id);
    const fromIdx = order.indexOf(draggedId);
    const toIdx = order.indexOf(targetId);
    if (fromIdx >= 0 && toIdx >= 0) {
      const [moved] = order.splice(fromIdx, 1);
      order.splice(toIdx, 0, moved);
      onReorderLayers(order);
    }
    setDraggedId(null);
    setDragOverId(null);
  };

  return (
    <section
      className={`rounded-xl border border-stone-600/80 bg-[#2f2d2a] p-2.5 text-stone-100 flex flex-col ${
        fillHeight ? 'flex-1 min-h-0' : ''
      }`}
    >
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 mb-2">
        <h3 className="text-xs font-bold tracking-wide text-stone-200">
          เลเยอร์ ({layers.length}/{MAX_LAYERS})
        </h3>
        <button
          type="button"
          disabled={layers.length >= MAX_LAYERS}
          onClick={onAddLayer}
          className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
        >
          <IconPlus size={13} />
          เพิ่ม
        </button>
      </div>

      {/* Active layer action bar (clean, zero accidental taps!) */}
      {activeLayer && (
        <div className="shrink-0 mb-2 rounded-lg border border-stone-600/70 bg-stone-800/65 p-1.5 space-y-1.5">
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              disabled={layers.length >= MAX_LAYERS}
              onClick={() => onDuplicateLayer(activeLayer.id)}
              title="ทำสำเนาเลเยอร์"
              className="inline-flex items-center gap-1 rounded-md bg-stone-700/90 px-2 py-1 text-[10px] font-semibold text-stone-100 hover:bg-stone-600 disabled:opacity-35 cursor-pointer"
            >
              <IconCopy size={12} />
              สำเนา
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateLayer(activeLayer.id, { alphaLock: !activeLayer.alphaLock })
              }
              title="ล็อกความโปร่งใส (วาดติดเฉพาะส่วนที่มีสีแล้ว)"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-semibold cursor-pointer transition ${
                activeLayer.alphaLock
                  ? 'bg-amber-500 text-stone-950'
                  : 'bg-stone-700/90 text-stone-100 hover:bg-stone-600'
              }`}
            >
              <IconLock size={12} />
              α ล็อก
            </button>
            <button
              type="button"
              disabled={activeBottomIdx <= 0}
              onClick={() => onMergeDown(activeLayer.id)}
              title="รวมลงเลเยอร์ล่าง (Undo ย้อนกลับได้)"
              className="inline-flex items-center gap-1 rounded-md bg-stone-700/90 px-2 py-1 text-[10px] font-semibold text-teal-200 hover:bg-stone-600 disabled:opacity-35 cursor-pointer"
            >
              <IconMerge size={12} />
              รวมลง
            </button>
            <button
              type="button"
              disabled={activeBottomIdx >= layers.length - 1}
              onClick={() => onMoveLayer(activeLayer.id, 'up')}
              title="เลื่อนขึ้น"
              className="rounded-md bg-stone-700/90 p-1 text-stone-200 hover:bg-stone-600 disabled:opacity-35 cursor-pointer"
            >
              <IconChevronUp size={13} />
            </button>
            <button
              type="button"
              disabled={activeBottomIdx <= 0}
              onClick={() => onMoveLayer(activeLayer.id, 'down')}
              title="เลื่อนลง"
              className="rounded-md bg-stone-700/90 p-1 text-stone-200 hover:bg-stone-600 disabled:opacity-35 cursor-pointer"
            >
              <IconChevronDown size={13} />
            </button>
            <button
              type="button"
              disabled={layers.length <= 1}
              onClick={() => onDeleteLayer(activeLayer.id)}
              title="ลบเลเยอร์ (Undo ย้อนกลับได้)"
              className="ml-auto rounded-md bg-rose-950/70 p-1 text-rose-200 hover:bg-rose-800 disabled:opacity-35 cursor-pointer"
            >
              <IconTrash size={13} />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[10px] text-stone-300 shrink-0">ความทึบ</span>
            <input
              type="range"
              min={0}
              max={100}
              value={activeLayer.opacity}
              onPointerDown={() => {
                opacityStartRef.current = activeLayer.opacity;
              }}
              onTouchStart={() => {
                opacityStartRef.current = activeLayer.opacity;
              }}
              onChange={(e) =>
                onUpdateLayer(
                  activeLayer.id,
                  { opacityPct: Number(e.target.value) },
                  { recordHistory: false }
                )
              }
              onPointerUp={(e) => {
                const startVal = opacityStartRef.current;
                opacityStartRef.current = null;
                if (startVal !== null) {
                  onUpdateLayer(
                    activeLayer.id,
                    { opacityPct: Number((e.target as HTMLInputElement).value) },
                    { recordHistory: true, beforeOpacityPct: startVal }
                  );
                }
              }}
              onTouchEnd={(e) => {
                const startVal = opacityStartRef.current;
                opacityStartRef.current = null;
                if (startVal !== null) {
                  onUpdateLayer(
                    activeLayer.id,
                    { opacityPct: Number((e.target as HTMLInputElement).value) },
                    { recordHistory: true, beforeOpacityPct: startVal }
                  );
                }
              }}
              className="flex-1 h-1.5 cursor-pointer accent-amber-500"
            />
            <span className="w-8 text-right font-mono text-[10px] text-stone-300 shrink-0">
              {activeLayer.opacity}%
            </span>
          </div>
        </div>
      )}

      {/* Layer list (top -> bottom, drag & drop reorderable!) */}
      <div
        className={`space-y-1 overflow-y-auto pr-0.5 ${
          fillHeight ? 'flex-1 min-h-0' : 'max-h-56'
        }`}
      >
        {displayOrder.map((layer) => {
          const isActive = layer.id === activeLayerId;
          const isOver = dragOverId === layer.id && draggedId !== layer.id;

          return (
            <div
              key={layer.id}
              draggable
              onDragStart={() => setDraggedId(layer.id)}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverId(layer.id);
              }}
              onDragLeave={() => {
                if (dragOverId === layer.id) setDragOverId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                handleDropOnLayer(layer.id);
              }}
              onDragEnd={() => {
                setDraggedId(null);
                setDragOverId(null);
              }}
              onClick={() => onSelectLayer(layer.id)}
              className={`flex items-center gap-2 rounded-lg border p-1.5 transition cursor-pointer ${
                isActive
                  ? 'border-amber-400 bg-amber-500/20'
                  : 'border-stone-600/70 bg-stone-800/55 hover:bg-stone-700/60'
              } ${isOver ? 'ring-2 ring-teal-400' : ''}`}
            >
              {/* Visibility toggle */}
              <button
                type="button"
                title={layer.visible ? 'ซ่อนเลเยอร์' : 'แสดงเลเยอร์'}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLayer(layer.id, { visible: !layer.visible });
                }}
                className={`shrink-0 h-7 w-7 rounded-md flex items-center justify-center transition cursor-pointer ${
                  layer.visible
                    ? 'bg-stone-700 text-amber-300 hover:bg-stone-600'
                    : 'bg-stone-900 text-stone-500 hover:bg-stone-700'
                }`}
              >
                {layer.visible ? <IconEye size={14} /> : <IconEyeOff size={14} />}
              </button>

              {/* Thumbnail */}
              <div className="checkerboard shrink-0 h-9 w-7 rounded-[3px] overflow-hidden border border-stone-500">
                {layer.thumbnailUrl && (
                  <img
                    src={layer.thumbnailUrl}
                    alt={layer.name}
                    className={`h-full w-full object-contain ${layer.visible ? '' : 'opacity-30'}`}
                  />
                )}
              </div>

              {/* Name & badges */}
              <div className="flex-1 min-w-0">
                {editingId === layer.id ? (
                  <input
                    type="text"
                    value={nameDraft}
                    maxLength={24}
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={() => commitRename(layer.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(layer.id);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    className="w-full rounded border border-amber-400 bg-stone-900 px-1.5 py-0.5 text-xs text-white focus:outline-none"
                  />
                ) : (
                  <div
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startRename(layer);
                    }}
                    className="flex items-center justify-between gap-1"
                  >
                    <span className="truncate text-xs font-semibold text-stone-100">
                      {layer.name}
                    </span>
                    <button
                      type="button"
                      title="เปลี่ยนชื่อ"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(layer);
                      }}
                      className="text-stone-400 hover:text-amber-300 shrink-0 p-0.5 cursor-pointer"
                    >
                      <IconEdit size={11} />
                    </button>
                  </div>
                )}
                <div className="flex items-center gap-1.5 text-[10px] text-stone-400 font-mono">
                  <span>{layer.opacity}%</span>
                  {layer.alphaLock && (
                    <span className="rounded bg-amber-500/25 px-1 text-[9px] font-bold text-amber-300">
                      α
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Background Color Row */}
      <div className="shrink-0 mt-2 pt-2 border-t border-stone-600/70">
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="text-[11px] font-semibold text-stone-300">สีพื้นหลัง</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChangeBackground(primaryColor)}
              className="rounded border border-stone-600 bg-stone-800 px-1.5 py-0.5 text-[10px] text-stone-200 hover:bg-stone-700 cursor-pointer"
            >
              ใช้สีพู่กัน
            </button>
            <input
              type="color"
              value={backgroundColor}
              onChange={(e) => onChangeBackground(e.target.value)}
              title="เลือกสีพื้นหลัง"
              className="h-5 w-6 cursor-pointer rounded border border-stone-500 bg-transparent p-0"
            />
          </div>
        </div>
        <div className="grid grid-cols-6 gap-1">
          {BG_SWATCHES.map((hex) => (
            <button
              key={hex}
              type="button"
              title={hex}
              onClick={() => onChangeBackground(hex)}
              className={`h-4 w-full rounded border cursor-pointer transition ${
                hex.toUpperCase() === backgroundColor.toUpperCase()
                  ? 'border-amber-400 ring-1 ring-amber-400'
                  : 'border-stone-500/80 hover:scale-105'
              }`}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
