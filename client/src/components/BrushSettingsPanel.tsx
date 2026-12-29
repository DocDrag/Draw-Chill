import {
  BRUSH_PRESETS,
  ERASER_MODES,
  type BrushPreset,
  type EraserMode,
  type ShapeKind,
  type ToolType,
} from '../canvas/brushes';

interface BrushSettingsPanelProps {
  tool: ToolType;
  brush: BrushPreset;
  eraserMode: EraserMode;
  shapeKind: ShapeKind;
  shapeFilled: boolean;
  fillTolerance: number;
  fillSampleAllLayers: boolean;
  size: number;
  opacity: number; // 0.01..1
  stabilizer: number; // 0..10
  color: string;
  zoomPct: number;
  onChangeBrush: (brush: BrushPreset) => void;
  onChangeEraserMode: (mode: EraserMode) => void;
  onChangeShapeKind: (kind: ShapeKind) => void;
  onChangeShapeFilled: (filled: boolean) => void;
  onChangeFillTolerance: (tol: number) => void;
  onChangeFillSampleAllLayers: (sampleAll: boolean) => void;
  onChangeSize: (size: number) => void;
  onChangeOpacity: (opacity: number) => void;
  onChangeStabilizer: (stabilizer: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
}

const SIZE_QUICK_PRESETS = [3, 8, 20, 50, 120];

const SHAPE_OPTIONS: { id: ShapeKind; label: string }[] = [
  { id: 'line', label: 'เส้นตรง' },
  { id: 'rect', label: 'สี่เหลี่ยม' },
  { id: 'ellipse', label: 'วงกลม' },
];

export function BrushSettingsPanel({
  tool,
  brush,
  eraserMode,
  shapeKind,
  shapeFilled,
  fillTolerance,
  fillSampleAllLayers,
  size,
  opacity,
  stabilizer,
  color,
  zoomPct,
  onChangeBrush,
  onChangeEraserMode,
  onChangeShapeKind,
  onChangeShapeFilled,
  onChangeFillTolerance,
  onChangeFillSampleAllLayers,
  onChangeSize,
  onChangeOpacity,
  onChangeStabilizer,
  onZoomIn,
  onZoomOut,
  onZoomReset,
}: BrushSettingsPanelProps) {
  const opacityPct = Math.round(opacity * 100);
  const previewDotSize = Math.max(4, Math.min(54, size * 0.45 + 3));
  const isSoft =
    (tool === 'brush' && brush === 'soft') || (tool === 'eraser' && eraserMode === 'soft');

  const panelTitle =
    tool === 'brush'
      ? 'ตั้งค่าหัวแปรง'
      : tool === 'eraser'
        ? 'ตั้งค่ายางลบ'
        : tool === 'fill'
          ? 'ตั้งค่าถังสี (Fill)'
          : tool === 'shape'
            ? 'ตั้งค่ารูปทรง'
            : tool === 'eyedropper'
              ? 'หลอดดูดสี'
              : tool === 'move'
                ? 'ขยับภาพในเลเยอร์'
                : 'มุมมองและซูม';

  return (
    <section className="rounded-xl border border-stone-600/80 bg-[#2f2d2a] p-3 text-stone-100">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-bold tracking-wide text-stone-200">{panelTitle}</h3>
        {(tool === 'brush' || tool === 'eraser' || tool === 'shape') && (
          <span className="text-[11px] font-mono text-stone-400">{size} px</span>
        )}
      </div>

      {/* Flood Fill settings */}
      {tool === 'fill' && (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">
                ความเผื่อสี (Tolerance)
              </span>
              <input
                type="number"
                min={0}
                max={100}
                value={fillTolerance}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    onChangeFillTolerance(Math.max(0, Math.min(100, Math.round(n))));
                  }
                }}
                className="w-12 rounded border border-stone-600 bg-stone-800 px-1 py-0.5 text-center text-[11px] font-mono text-stone-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={fillTolerance}
              onChange={(e) => onChangeFillTolerance(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-[11px] font-semibold text-stone-300 block">ขอบเขตอ้างอิงเส้น</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeFillSampleAllLayers(false)}
                className={`rounded-lg border py-1.5 px-2 text-[11px] font-semibold cursor-pointer transition ${
                  !fillSampleAllLayers
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                }`}
              >
                เฉพาะเลเยอร์นี้
              </button>
              <button
                type="button"
                onClick={() => onChangeFillSampleAllLayers(true)}
                className={`rounded-lg border py-1.5 px-2 text-[11px] font-semibold cursor-pointer transition ${
                  fillSampleAllLayers
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                }`}
              >
                ทุกเลเยอร์ที่แสดง
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">ความทึบสีที่เท</span>
              <span className="text-[11px] font-mono text-stone-400">{opacityPct}%</span>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              value={opacityPct}
              onChange={(e) => onChangeOpacity(Number(e.target.value) / 100)}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
          </div>
          <p className="rounded-lg bg-stone-800/70 px-2.5 py-1.5 text-[10px] text-stone-300">
            คำนวณบน Web Worker แยกเธรด พร้อมเกลี่ยขอบกันเส้นขาว 1 px
          </p>
        </div>
      )}

      {/* Eyedropper info */}
      {tool === 'eyedropper' && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-3 rounded-lg border border-stone-600 bg-stone-800/60 p-2.5">
            <span
              className="h-10 w-10 rounded-lg border-2 border-white shadow-sm shrink-0"
              style={{ backgroundColor: color }}
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-stone-100">สีที่เลือกอยู่</div>
              <div className="font-mono text-xs text-amber-200">{color.toUpperCase()}</div>
            </div>
          </div>
          <p className="rounded-lg bg-stone-800/70 px-2.5 py-2 text-[11px] text-stone-300">
            คลิกหรือลากบนกระดาษเพื่อดูดสีที่เห็นบนจอ (หรือกด <b>Alt + คลิก</b> ระหว่างใช้พู่กันได้ทันที)
          </p>
        </div>
      )}

      {/* Move layer content info */}
      {tool === 'move' && (
        <div className="space-y-2.5">
          <p className="rounded-lg bg-stone-800/70 px-2.5 py-2 text-[11px] text-stone-300">
            ลากบนกระดาษเพื่อขยับตำแหน่งภาพใน <b>เลเยอร์ปัจจุบัน</b> (กด <b>Shift</b> ค้างเพื่อล็อกแกนแนวนอน/แนวตั้ง) — กด <b>Ctrl+Z</b> ย้อนกลับได้เสมอ
          </p>
        </div>
      )}

      {/* Pan / Zoom controls */}
      {tool === 'pan' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-stone-300">ระดับซูมปัจจุบัน</span>
            <span className="font-mono font-bold text-amber-200">{zoomPct}%</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={onZoomOut}
              className="rounded-lg border border-stone-600 bg-stone-800 py-2 text-xs font-bold text-stone-100 hover:bg-stone-700 cursor-pointer"
            >
              ซูมออก −
            </button>
            <button
              type="button"
              onClick={onZoomReset}
              className="rounded-lg bg-amber-600 py-2 text-xs font-bold text-white hover:bg-amber-700 cursor-pointer"
            >
              พอดีจอ
            </button>
            <button
              type="button"
              onClick={onZoomIn}
              className="rounded-lg border border-stone-600 bg-stone-800 py-2 text-xs font-bold text-stone-100 hover:bg-stone-700 cursor-pointer"
            >
              ซูมเข้า +
            </button>
          </div>
          <p className="rounded-lg bg-stone-800/70 px-2.5 py-2 text-[11px] text-stone-300">
            ลากกระดาษเพื่อเลื่อนมุมมอง หรือใช้ล้อเมาส์ / บีบสองนิ้วเพื่อซูมได้ตลอดเวลา (หรือกด <b>Space + ลาก</b>)
          </p>
        </div>
      )}

      {/* Shape tool settings */}
      {tool === 'shape' && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-1.5">
            {SHAPE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeShapeKind(opt.id)}
                className={`rounded-lg border py-1.5 px-1 text-[11px] font-bold cursor-pointer transition ${
                  shapeKind === opt.id
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {shapeKind !== 'line' && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChangeShapeFilled(false)}
                className={`rounded-lg border py-1.5 text-[11px] font-semibold cursor-pointer transition ${
                  !shapeFilled
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                }`}
              >
                เส้นขอบ
              </button>
              <button
                type="button"
                onClick={() => onChangeShapeFilled(true)}
                className={`rounded-lg border py-1.5 text-[11px] font-semibold cursor-pointer transition ${
                  shapeFilled
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                }`}
              >
                เติมสีทึบ
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">ความหนาเส้น</span>
              <input
                type="number"
                min={1}
                max={200}
                value={size}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) onChangeSize(Math.max(1, Math.min(200, Math.round(n))));
                }}
                className="w-14 rounded border border-stone-600 bg-stone-800 px-1.5 py-0.5 text-center text-[11px] font-mono text-stone-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <input
              type="range"
              min={1}
              max={200}
              value={size}
              onChange={(e) => onChangeSize(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">ความทึบ</span>
              <span className="text-[11px] font-mono text-stone-400">{opacityPct}%</span>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              value={opacityPct}
              onChange={(e) => onChangeOpacity(Number(e.target.value) / 100)}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
          </div>

          <p className="rounded-lg bg-stone-800/70 px-2.5 py-1.5 text-[10px] text-stone-300">
            กด <b>Shift</b> ค้างขณะลากเพื่อวาดเส้น 45° / จัตุรัส / วงกลมเป๊ะ
          </p>
        </div>
      )}

      {/* Brush / Eraser settings */}
      {(tool === 'brush' || tool === 'eraser') && (
        <>
          <div className="mb-3 flex h-16 items-center justify-center rounded-lg border border-stone-600 bg-white/95">
            <div
              className="rounded-full transition-all duration-75"
              style={{
                width: `${previewDotSize}px`,
                height: `${previewDotSize}px`,
                opacity: tool === 'brush' && brush === 'marker' ? opacity * 0.78 : opacity,
                backgroundColor: tool === 'eraser' ? '#78716C' : color,
                border: tool === 'eraser' ? '1.5px dashed #292524' : undefined,
                boxShadow: isSoft
                  ? `0 0 ${Math.max(4, previewDotSize * 0.45)}px ${tool === 'eraser' ? '#78716C' : color}`
                  : undefined,
              }}
            />
          </div>

          {tool === 'brush' ? (
            <div className="space-y-1 mb-3">
              {BRUSH_PRESETS.map((preset) => {
                const active = brush === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChangeBrush(preset.id)}
                    className={`w-full flex flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                      active
                        ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                        : 'border-stone-600/70 bg-stone-800/50 text-stone-200 hover:bg-stone-700/60'
                    }`}
                  >
                    <span className="text-xs font-bold">{preset.label}</span>
                    <span className="text-[10px] text-stone-400">{preset.description}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="mb-3 space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                {ERASER_MODES.map((m) => {
                  const active = eraserMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeEraserMode(m.id)}
                      className={`rounded-lg border px-2.5 py-2 text-center transition cursor-pointer ${
                        active
                          ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                          : 'border-stone-600/70 bg-stone-800/50 text-stone-200 hover:bg-stone-700/60'
                      }`}
                    >
                      <div className="text-xs font-bold">{m.label}</div>
                      <div className="text-[10px] text-stone-400 mt-0.5">{m.description}</div>
                    </button>
                  );
                })}
              </div>
              <p className="rounded-lg bg-stone-800/70 px-2.5 py-1.5 text-[10px] text-stone-300">
                ลบเฉพาะเลเยอร์ที่กำลังวาด ไม่ลบสีพื้นหลัง
              </p>
            </div>
          )}

          {/* Size */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">ขนาด</span>
              <input
                type="number"
                min={1}
                max={200}
                value={size}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    onChangeSize(Math.max(1, Math.min(200, Math.round(n))));
                  }
                }}
                className="w-14 rounded border border-stone-600 bg-stone-800 px-1.5 py-0.5 text-center text-[11px] font-mono text-stone-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <input
              type="range"
              min={1}
              max={200}
              value={size}
              onChange={(e) => onChangeSize(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
            <div className="flex items-center justify-between gap-1">
              {SIZE_QUICK_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => onChangeSize(preset)}
                  className={`flex-1 rounded border py-0.5 text-[10px] font-mono cursor-pointer transition ${
                    size === preset
                      ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                      : 'border-stone-600/70 bg-stone-800/50 text-stone-300 hover:bg-stone-700'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          {/* Opacity */}
          <div className="mt-3 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-stone-300">ความทึบ</span>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={opacityPct}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      onChangeOpacity(Math.max(1, Math.min(100, Math.round(n))) / 100);
                    }
                  }}
                  className="w-12 rounded border border-stone-600 bg-stone-800 px-1 py-0.5 text-center text-[11px] font-mono text-stone-100 focus:border-amber-400 focus:outline-none"
                />
                <span className="text-[10px] text-stone-400">%</span>
              </div>
            </div>
            <input
              type="range"
              min={1}
              max={100}
              value={opacityPct}
              onChange={(e) => onChangeOpacity(Number(e.target.value) / 100)}
              className="w-full h-1.5 cursor-pointer accent-amber-500"
            />
          </div>

          {/* Stabilizer */}
          <div className="mt-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-stone-300">ความเรียบเส้น</span>
              <span className="text-[11px] font-mono text-stone-400">{stabilizer}/10</span>
            </div>
            <input
              type="range"
              min={0}
              max={10}
              value={stabilizer}
              onChange={(e) => onChangeStabilizer(Number(e.target.value))}
              className="w-full h-1.5 cursor-pointer accent-teal-500"
            />
          </div>
        </>
      )}
    </section>
  );
}
