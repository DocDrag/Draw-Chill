import type { DirtyRect, ShapeKind, ToolType } from './brushes.ts';

export interface ViewportTransform {
  zoom: number;
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 5.0;
export const DEFAULT_VIEWPORT: ViewportTransform = { zoom: 1, panX: 0, panY: 0 };

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

export function clampPan(panX: number, panY: number, zoom: number, maxRange = 1400): { panX: number; panY: number } {
  const bound = Math.max(320, maxRange * zoom);
  return {
    panX: Math.max(-bound, Math.min(bound, panX)),
    panY: Math.max(-bound, Math.min(bound, panY)),
  };
}

/**
 * Zooms smoothly while keeping the point (offsetX, offsetY) relative to the stage center stationary.
 */
export function zoomAroundOffset(
  vp: ViewportTransform,
  nextZoomRaw: number,
  offsetX: number,
  offsetY: number
): ViewportTransform {
  const nextZoom = clampZoom(nextZoomRaw);
  if (Math.abs(nextZoom - vp.zoom) < 0.0001) return vp;
  const ratio = nextZoom / vp.zoom;
  const rawPanX = offsetX - (offsetX - vp.panX) * ratio;
  const rawPanY = offsetY - (offsetY - vp.panY) * ratio;
  const clamped = clampPan(rawPanX, rawPanY, nextZoom);
  return {
    zoom: nextZoom,
    panX: clamped.panX,
    panY: clamped.panY,
  };
}

export function stepBrushSize(current: number, dir: 1 | -1): number {
  let delta = 1;
  if (current >= 80) delta = 10;
  else if (current >= 30) delta = 5;
  else if (current >= 10) delta = 2;
  if (dir === -1 && current <= 10) delta = 1;
  return Math.max(1, Math.min(200, current + dir * delta));
}

/**
 * Draws a geometric shape preview onto strokeCanvas and returns its dirty bounding box.
 * When `constrain` (Shift) is true: lines snap to 45 deg; rects/ellipses become squares/circles.
 */
export function drawShapePreview(
  ctx: CanvasRenderingContext2D,
  kind: ShapeKind,
  filled: boolean,
  x0: number,
  y0: number,
  x1Raw: number,
  y1Raw: number,
  constrain: boolean,
  color: string,
  lineWidth: number
): DirtyRect {
  let x1 = x1Raw;
  let y1 = y1Raw;

  if (constrain) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    if (kind === 'line') {
      const len = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      x1 = x0 + Math.cos(angle) * len;
      y1 = y0 + Math.sin(angle) * len;
    } else {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      x1 = x0 + (dx < 0 ? -side : side);
      y1 = y0 + (dy < 0 ? -side : side);
    }
  }

  const lw = Math.max(1, lineWidth);
  const pad = Math.ceil(lw / 2 + 4);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  if (kind === 'line') {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  } else if (kind === 'rect') {
    const rx = Math.min(x0, x1);
    const ry = Math.min(y0, y1);
    const rw = Math.abs(x1 - x0);
    const rh = Math.abs(y1 - y0);
    ctx.rect(rx, ry, rw, rh);
    if (filled) ctx.fill();
    else ctx.stroke();
  } else {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = Math.max(0.5, Math.abs(x1 - x0) / 2);
    const ry = Math.max(0.5, Math.abs(y1 - y0) / 2);
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    if (filled) ctx.fill();
    else ctx.stroke();
  }
  ctx.restore();

  return {
    minX: Math.min(x0, x1) - pad,
    minY: Math.min(y0, y1) - pad,
    maxX: Math.max(x0, x1) + pad,
    maxY: Math.max(y0, y1) + pad,
  };
}

export type ShortcutAction =
  | { type: 'tool'; tool: ToolType }
  | { type: 'swap_colors' }
  | { type: 'size'; dir: 1 | -1 }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'zoom_in' }
  | { type: 'zoom_out' }
  | { type: 'zoom_reset' }
  | { type: 'flip_horizontal' }
  | { type: 'toggle_zen' }
  | { type: 'toggle_help' }
  | { type: 'escape' };

/**
 * Resolves keyboard shortcuts using `e.code` so they work identically on Thai & English layouts.
 */
export function resolveToolShortcut(e: {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): ShortcutAction | null {
  if (e.ctrlKey || e.metaKey) {
    if (e.code === 'KeyZ') {
      return e.shiftKey ? { type: 'redo' } : { type: 'undo' };
    }
    if (e.code === 'KeyY') return { type: 'redo' };
    if (e.code === 'Equal' || e.code === 'NumpadAdd') return { type: 'zoom_in' };
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') return { type: 'zoom_out' };
    if (e.code === 'Digit0' || e.code === 'Numpad0') return { type: 'zoom_reset' };
    return null;
  }

  if (e.altKey) return null;

  switch (e.code) {
    case 'KeyB':
      return { type: 'tool', tool: 'brush' };
    case 'KeyE':
      return { type: 'tool', tool: 'eraser' };
    case 'KeyI':
      return { type: 'tool', tool: 'eyedropper' };
    case 'KeyG':
      return { type: 'tool', tool: 'fill' };
    case 'KeyU':
      return { type: 'tool', tool: 'shape' };
    case 'KeyV':
      return { type: 'tool', tool: 'move' };
    case 'KeyH':
      return { type: 'tool', tool: 'pan' };
    case 'KeyM':
      return { type: 'flip_horizontal' };
    case 'Tab':
      return { type: 'toggle_zen' };
    case 'KeyX':
      return { type: 'swap_colors' };
    case 'BracketLeft':
      return { type: 'size', dir: -1 };
    case 'BracketRight':
      return { type: 'size', dir: 1 };
    case 'Equal':
    case 'NumpadAdd':
      return { type: 'zoom_in' };
    case 'Minus':
    case 'NumpadSubtract':
      return { type: 'zoom_out' };
    case 'Digit0':
    case 'Numpad0':
      return { type: 'zoom_reset' };
    case 'F1':
      return { type: 'toggle_help' };
    case 'Slash':
      return e.shiftKey ? { type: 'toggle_help' } : null;
    case 'Escape':
      return { type: 'escape' };
    default:
      return null;
  }
}

export const SHORTCUT_ITEMS: { keys: string; label: string }[] = [
  { keys: 'B', label: 'พู่กัน (Brush)' },
  { keys: 'E (แตะ) / กดค้าง', label: 'ยางลบ / กดค้างเพื่อลบชั่วคราวแล้วปล่อยกลับเป็นพู่กัน' },
  { keys: 'G', label: 'ถังสี (Flood Fill)' },
  { keys: 'I หรือ Alt + คลิก', label: 'หลอดดูดสี (Eyedropper)' },
  { keys: 'U', label: 'รูปทรงพื้นฐาน (เส้น / สี่เหลี่ยม / วงกลม)' },
  { keys: 'V', label: 'ขยับภาพในเลเยอร์ (Move Layer)' },
  { keys: 'H หรือ Space + ลาก', label: 'เลื่อนกระดาษ (Pan)' },
  { keys: 'M', label: 'พลิกกระจกซ้าย-ขวา (Flip Mirror)' },
  { keys: 'Tab', label: 'ซ่อน / แสดงแผงเครื่องมือ (Zen Mode)' },
  { keys: 'ล้อเมาส์ / บีบ 2 นิ้ว', label: 'ซูมเข้า-ออก (Zoom)' },
  { keys: '+ / - / 0', label: 'ซูมเข้า / ซูมออก / รีเซ็ตมุมมอง 100%' },
  { keys: '[ / ]', label: 'ลด / เพิ่มขนาดหัวแปรง' },
  { keys: 'Shift + Alt + ลากซ้าย-ขวา', label: 'ปรับขนาดหัวแปรงสดตรงปลายเมาส์' },
  { keys: 'X', label: 'สลับสีหลักและสีรอง' },
  { keys: 'Shift + ลากรูปทรง/ขยับ', label: 'ล็อก 45° / จัตุรัส / วงกลม / แกนตรง' },
  { keys: 'Ctrl + Z / Ctrl + Y', label: 'ย้อนกลับ / ทำซ้ำ (รวมเลเยอร์/ลบ/เปลี่ยนสีพื้นหลัง)' },
  { keys: 'แตะ 2 นิ้ว / 3 นิ้ว (มือถือ)', label: 'ย้อนกลับ / ทำซ้ำ ทันที' },
  { keys: 'แตะค้างบนกระดาษ (มือถือ)', label: 'ดูดสีด่วนตรงปลายนิ้ว' },
  { keys: '? หรือ F1', label: 'เปิด / ปิดหน้าต่างคีย์ลัดนี้' },
];
