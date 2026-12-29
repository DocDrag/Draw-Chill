import { hexToRgb } from './color.ts';

export type ToolType = 'brush' | 'eraser' | 'fill' | 'eyedropper' | 'shape' | 'move' | 'pan';
export type BrushPreset = 'round' | 'soft' | 'pencil' | 'marker' | 'spray';
export type EraserMode = 'hard' | 'soft';
export type ShapeKind = 'line' | 'rect' | 'ellipse';

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number; // 0..1
}

export interface StrokeStyle {
  tool: ToolType;
  brush: BrushPreset;
  eraserMode: EraserMode;
  color: string; // '#RRGGBB'
  size: number; // 1..200 diameter in logical px
  opacity: number; // 0.01..1.0
  stabilizer: number; // 0..10
  seed: number; // uint32 deterministic PRNG seed
  alphaLock?: boolean;
}

export interface DirtyRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BrushPresetMeta {
  id: BrushPreset;
  label: string;
  description: string;
}

export const BRUSH_PRESETS: BrushPresetMeta[] = [
  { id: 'round', label: 'ปากกากลม', description: 'เส้นเรียบคม เหมาะตัดเส้น' },
  { id: 'soft', label: 'พู่กันนุ่ม', description: 'ขอบฟุ้ง เหมาะลงเงา/ไล่สี' },
  { id: 'pencil', label: 'ดินสอ', description: 'เท็กซ์เจอร์สากเบา ๆ สำหรับร่าง' },
  { id: 'marker', label: 'มาร์กเกอร์', description: 'หัวตัดโปร่งแสง ทับกันแล้วเข้ม' },
  { id: 'spray', label: 'สเปรย์', description: 'เม็ดสีกระจายรอบหัวแปรง' },
];

export const ERASER_MODES: { id: EraserMode; label: string; description: string }[] = [
  { id: 'hard', label: 'ขอบคม', description: 'ลบสะอาดเต็มขอบ' },
  { id: 'soft', label: 'ขอบนุ่ม', description: 'ลบนุ่ม ๆ ไล่น้ำหนัก' },
];

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed(): number {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0];
  }
  return Math.floor(Math.random() * 0xffffffff) >>> 0;
}

export function expandDirtyRect(rect: DirtyRect | null, x: number, y: number, pad: number): DirtyRect {
  const minX = x - pad;
  const minY = y - pad;
  const maxX = x + pad;
  const maxY = y + pad;
  if (!rect) {
    return { minX, minY, maxX, maxY };
  }
  return {
    minX: Math.min(rect.minX, minX),
    minY: Math.min(rect.minY, minY),
    maxX: Math.max(rect.maxX, maxX),
    maxY: Math.max(rect.maxY, maxY),
  };
}

export function mergeDirtyRects(a: DirtyRect | null, b: DirtyRect | null): DirtyRect | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function getEffectiveCompositeOpacity(style: StrokeStyle): number {
  if (style.tool === 'brush' && style.brush === 'marker') {
    return Math.max(0.01, Math.min(1, style.opacity * 0.78));
  }
  return Math.max(0.01, Math.min(1, style.opacity));
}

export function getDabSpacing(style: StrokeStyle, radius: number): number {
  if (style.tool === 'eraser') {
    return style.eraserMode === 'soft'
      ? Math.max(1.0, radius * 0.22)
      : Math.max(0.6, radius * 0.25);
  }
  switch (style.brush) {
    case 'soft':
      return Math.max(1.0, radius * 0.22);
    case 'pencil':
      return Math.max(0.75, radius * 0.3);
    case 'marker':
      return Math.max(0.6, radius * 0.18);
    case 'spray':
      return Math.max(1.5, radius * 0.25);
    case 'round':
    default:
      return Math.max(0.6, radius * 0.25);
  }
}

export function getDabRadius(style: StrokeStyle, pressure: number): number {
  const half = Math.max(0.5, style.size / 2);
  const p = Math.max(0.05, Math.min(1, pressure));
  if (style.tool === 'brush' && style.brush === 'spray') {
    return half;
  }
  if (style.tool === 'brush' && style.brush === 'pencil') {
    return Math.max(0.5, half * (0.45 + 0.55 * p));
  }
  return Math.max(0.5, half * (0.35 + 0.65 * p));
}

export function getDabPad(style: StrokeStyle): number {
  const half = Math.max(1, style.size / 2);
  if (style.tool === 'brush' && style.brush === 'spray') {
    return Math.ceil(half + 4);
  }
  if (style.tool === 'brush' && style.brush === 'pencil') {
    return Math.ceil(half + 4);
  }
  return Math.ceil(half + 3);
}

/**
 * Stamps a single dab onto the active stroke buffer canvas.
 * Eraser strokes always paint opaque black here and are composited via `destination-out`.
 */
export function stampDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  pressure: number,
  style: StrokeStyle,
  prng: () => number
): void {
  const r = getDabRadius(style, pressure);
  const p = Math.max(0.05, Math.min(1, pressure));
  const isEraser = style.tool === 'eraser';
  const fillHex = isEraser ? '#000000' : style.color;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';

  // Hard round pen / hard eraser
  if ((isEraser && style.eraserMode === 'hard') || (!isEraser && style.brush === 'round')) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = fillHex;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Soft airbrush / soft eraser
  if ((isEraser && style.eraserMode === 'soft') || (!isEraser && style.brush === 'soft')) {
    const rgb = isEraser ? { r: 0, g: 0, b: 0 } : (hexToRgb(style.color) ?? { r: 0, g: 0, b: 0 });
    const innerAlpha = 0.22 * (0.4 + 0.6 * p);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${innerAlpha.toFixed(4)})`);
    grad.addColorStop(0.55, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(innerAlpha * 0.45).toFixed(4)})`);
    grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);
    ctx.globalAlpha = 1;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Marker (angled chisel nib)
  if (style.brush === 'marker') {
    const ry = Math.max(0.8, r * 0.42);
    ctx.globalAlpha = 1;
    ctx.fillStyle = fillHex;
    ctx.translate(x, y);
    ctx.rotate(-Math.PI / 6);
    ctx.beginPath();
    ctx.ellipse(0, 0, r, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Pencil (subtle textured graphite grains)
  if (style.brush === 'pencil') {
    ctx.fillStyle = fillHex;
    const grainCount = Math.max(3, Math.min(28, Math.round(r * 1.4 + 2)));
    const grainSize = Math.max(0.8, Math.min(2.6, r * 0.35));
    for (let i = 0; i < grainCount; i++) {
      const angle = prng() * Math.PI * 2;
      const dist = Math.sqrt(prng()) * r;
      const gx = x + Math.cos(angle) * dist;
      const gy = y + Math.sin(angle) * dist;
      const alpha = (0.45 + prng() * 0.5) * (0.45 + 0.55 * p);
      ctx.globalAlpha = alpha;
      ctx.fillRect(gx - grainSize / 2, gy - grainSize / 2, grainSize, grainSize);
    }
    ctx.restore();
    return;
  }

  // Spray (deterministic micro-dots scattered within radius r)
  ctx.fillStyle = fillHex;
  const count = Math.max(6, Math.min(70, Math.round(style.size * 0.45 * (0.5 + 0.5 * p))));
  for (let i = 0; i < count; i++) {
    const angle = prng() * Math.PI * 2;
    // Slight center bias for realistic air-spray falloff.
    const dist = Math.pow(prng(), 0.72) * r;
    const dx = x + Math.cos(angle) * dist;
    const dy = y + Math.sin(angle) * dist;
    const dotSize = prng() > 0.7 ? 2 : 1;
    ctx.globalAlpha = 0.35 + prng() * 0.65;
    ctx.fillRect(dx, dy, dotSize, dotSize);
  }
  ctx.restore();
}

/**
 * Draws a quadratic Bézier curve segment (from start -> mid control -> end) by spacing dabs evenly.
 */
export function drawQuadraticSegment(
  ctx: CanvasRenderingContext2D,
  p0: StrokePoint,
  control: StrokePoint,
  p2: StrokePoint,
  style: StrokeStyle,
  prng: () => number,
  spacingCarry: { carry: number }
): DirtyRect | null {
  const approxLen =
    Math.hypot(control.x - p0.x, control.y - p0.y) +
    Math.hypot(p2.x - control.x, p2.y - control.y);
  if (approxLen <= 0.001) {
    return null;
  }

  const samples = Math.max(2, Math.ceil(approxLen / 2));
  const pad = getDabPad(style);
  let bounds: DirtyRect | null = null;

  let prevX = p0.x;
  let prevY = p0.y;
  let carry = spacingCarry.carry;

  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    const inv = 1 - t;
    const x = inv * inv * p0.x + 2 * inv * t * control.x + t * t * p2.x;
    const y = inv * inv * p0.y + 2 * inv * t * control.y + t * t * p2.y;
    const pressure = inv * inv * p0.pressure + 2 * inv * t * control.pressure + t * t * p2.pressure;

    const segDist = Math.hypot(x - prevX, y - prevY);
    const radius = getDabRadius(style, pressure);
    const step = getDabSpacing(style, radius);

    let traveled = step - carry;
    if (carry === 0) {
      traveled = step;
    }

    while (traveled <= segDist) {
      const ratio = segDist > 0 ? traveled / segDist : 0;
      const sx = prevX + (x - prevX) * ratio;
      const sy = prevY + (y - prevY) * ratio;
      stampDab(ctx, sx, sy, pressure, style, prng);
      bounds = expandDirtyRect(bounds, sx, sy, pad);
      traveled += step;
    }
    carry = segDist - (traveled - step);
    if (carry < 0) carry = 0;

    prevX = x;
    prevY = y;
  }

  spacingCarry.carry = carry;
  return bounds;
}
