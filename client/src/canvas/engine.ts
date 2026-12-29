import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  MAX_LAYERS,
  OP_STROKE_BEGIN,
  OP_STROKE_END,
  OP_STROKE_POINTS,
  type CanvasMetaMsg,
  type ClientMessage,
  type DecodedBinaryFrame,
} from '../net/protocol.ts';
import {
  drawQuadraticSegment,
  expandDirtyRect,
  getDabPad,
  getEffectiveCompositeOpacity,
  mergeDirtyRects,
  mulberry32,
  randomSeed,
  stampDab,
  type BrushPreset,
  type DirtyRect,
  type EraserMode,
  type ShapeKind,
  type StrokePoint,
  type StrokeStyle,
  type ToolType,
} from './brushes.ts';
import { hexToRgb, rgbToHex } from './color.ts';
import { scanlineFloodFill, type FloodFillResult } from './fill.ts';
import { drawShapePreview } from './tools.ts';

export interface EngineLayer {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..1
  alphaLock: boolean;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  thumbnailUrl: string;
}

export interface LayerInfo {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..100 integer percent
  alphaLock: boolean;
  thumbnailUrl: string;
}

export interface LayerPropsSnapshot {
  name: string;
  visible: boolean;
  opacity: number; // 0..100
  alphaLock: boolean;
}

interface SavedLayerState extends LayerPropsSnapshot {
  id: number;
  image: ImageData;
}

export type SyncOperation =
  | { type: 'control'; msg: ClientMessage }
  | { type: 'layer_replace'; layerId: number; strokeSeq: number; canvas: HTMLCanvasElement };

type HistoryEntry =
  | {
      kind: 'pixel_patch';
      layerId: number;
      x: number;
      y: number;
      w: number;
      h: number;
      before: ImageData;
      after: ImageData;
    }
  | {
      kind: 'layer_add';
      layer: SavedLayerState;
      insertIndex: number;
      prevActiveId: number;
    }
  | {
      kind: 'layer_delete';
      layer: SavedLayerState;
      deletedIndex: number;
      prevActiveId: number;
      nextActiveId: number;
    }
  | {
      kind: 'layer_merge';
      sourceLayer: SavedLayerState;
      sourceIndex: number;
      targetId: number;
      targetBefore: ImageData;
      targetAfter: ImageData;
      prevActiveId: number;
    }
  | {
      kind: 'layer_reorder';
      beforeOrder: number[];
      afterOrder: number[];
    }
  | {
      kind: 'layer_props';
      layerId: number;
      before: LayerPropsSnapshot;
      after: LayerPropsSnapshot;
    }
  | {
      kind: 'background_color';
      before: string;
      after: string;
    };

interface IntRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HistorySnapshot {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

export interface CursorUpdate {
  visible: boolean;
  clientX: number;
  clientY: number;
}

export interface CanvasEngineCallbacks {
  onHistoryChange?: (history: HistorySnapshot) => void;
  onColorUsed?: (hex: string) => void;
  onCursorUpdate?: (cursor: CursorUpdate) => void;
  onLayersChange?: (layers: LayerInfo[], activeLayerId: number, backgroundColor: string) => void;
  onStrokeBeginSync?: (info: {
    layerId: number;
    style: StrokeStyle;
    strokeSeq: number;
    firstPoint: StrokePoint;
  }) => void;
  onStrokePointsSync?: (points: StrokePoint[]) => void;
  onStrokeEndSync?: (info: { layerId: number; strokeSeq: number }) => void;
  onLayerReplacedSync?: (info: {
    layerId: number;
    strokeSeq: number;
    canvas: HTMLCanvasElement;
  }) => void;
  onSyncOperations?: (ops: SyncOperation[]) => void;
  onColorPicked?: (hex: string) => void;
  onPanDelta?: (dxClient: number, dyClient: number) => void;
  onPinchZoom?: (
    scaleFactor: number,
    centerClientX: number,
    centerClientY: number,
    dxClient: number,
    dyClient: number
  ) => void;
  onFillBusyChange?: (busy: boolean) => void;
  onGestureNotice?: (text: string) => void;
  onBrushSizeDrag?: (newSize: number) => void;
}

const MAX_UNDO_STEPS = 50;
const THUMB_W = 48;
const THUMB_H = 60;
const LONG_PRESS_EYEDROPPER_MS = 450;

function createOffscreenCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function get2DContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D context is not available');
  }
  return ctx;
}

function clampIntRect(rect: DirtyRect | null, width: number, height: number): IntRect | null {
  if (!rect) return null;
  const x0 = Math.max(0, Math.floor(rect.minX));
  const y0 = Math.max(0, Math.floor(rect.minY));
  const x1 = Math.min(width, Math.ceil(rect.maxX));
  const y1 = Math.min(height, Math.ceil(rect.maxY));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;
  return { x: x0, y: y0, w, h };
}

export function normalizePointerPressure(e: PointerEvent): number {
  if (e.pointerType === 'pen') {
    const p = e.pressure;
    if (!Number.isFinite(p) || p <= 0) return 0.35;
    return Math.max(0.05, Math.min(1, p));
  }
  return 1.0;
}

function sameProps(a: LayerPropsSnapshot, b: LayerPropsSnapshot): boolean {
  return (
    a.name === b.name &&
    a.visible === b.visible &&
    a.opacity === b.opacity &&
    a.alphaLock === b.alphaLock
  );
}

/**
 * Pure-TS Canvas 2D Engine decoupled 100% from React re-renders.
 * Supports multi-layer 960x1200 drawing, Alpha Lock, Move Layer, Shapes, Web Worker Flood Fill,
 * Eyedropper, Horizontal Mirror, Stylus-only mode, Multi-touch gestures, and Unified 50-step Undo/Redo.
 */
export class CanvasEngine {
  public readonly width = CANVAS_WIDTH;
  public readonly height = CANVAS_HEIGHT;

  private backgroundColor = '#FFFFFF';
  private layers: EngineLayer[] = []; // bottom-to-top
  private activeLayerId = 1;
  private strokeSeq = 0;

  private displayCanvas: HTMLCanvasElement | null = null;
  private displayCtx: CanvasRenderingContext2D | null = null;

  private strokeBaseCanvas: HTMLCanvasElement;
  private strokeBaseCtx: CanvasRenderingContext2D;
  private strokeCanvas: HTMLCanvasElement;
  private strokeCtx: CanvasRenderingContext2D;

  private thumbCanvas: HTMLCanvasElement;
  private thumbCtx: CanvasRenderingContext2D;

  private style: StrokeStyle = {
    tool: 'brush',
    brush: 'round',
    eraserMode: 'hard',
    color: '#1C1917',
    size: 8,
    opacity: 1,
    stabilizer: 3,
    seed: 1,
  };

  private callbacks: CanvasEngineCallbacks;

  // Active local stroke state
  private activePointerId: number | null = null;
  private isStroking = false;
  private activeStyle: StrokeStyle | null = null;
  private activeStrokeLayerId = 1;
  private prng: () => number = mulberry32(1);
  private smoothX = 0;
  private smoothY = 0;
  private smoothP = 1;
  private lastPt: StrokePoint | null = null;
  private lastMid: StrokePoint | null = null;
  private spacingCarry = { carry: 0 };
  private strokeDirtyBounds: DirtyRect | null = null;

  // Replay state (F5 reconnect)
  private replayLayerId = 1;
  private replayStyle: StrokeStyle | null = null;
  private replayPrng: () => number = mulberry32(1);
  private replayLastPt: StrokePoint | null = null;
  private replayLastMid: StrokePoint | null = null;
  private replayCarry = { carry: 0 };

  // rAF dirty rect batching
  private pendingRenderRect: DirtyRect | null = null;
  private rafId: number | null = null;

  // Unified Command History (50 steps across pixel & layer actions)
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  // Tool & UX settings
  private fillTolerance = 32;
  private fillSampleAllLayers = false;
  private shapeKind: ShapeKind = 'rect';
  private shapeFilled = false;
  private spacePanning = false;
  private mirrored = false;
  private stylusOnly = false;
  private longPressEyedropper = true;

  private fillWorker: Worker | null = null;
  private fillJobSeq = 0;
  private isFilling = false;

  private activeMode: 'none' | 'stroke' | 'shape' | 'move' | 'eyedropper' | 'pan' | 'resize_brush' =
    'none';
  private panLastClient: { x: number; y: number } | null = null;
  private shapeStartPt: StrokePoint | null = null;
  private shapePrevDirty: DirtyRect | null = null;
  private moveStartPt: StrokePoint | null = null;
  private moveOffset = { dx: 0, dy: 0 };
  private resizeStartX = 0;
  private resizeStartSize = 8;

  // Multi-touch gesture tracking (pinch-zoom, 2-finger tap undo, 3-finger tap redo, long-press eyedropper)
  private activeTouches = new Map<number, { startX: number; startY: number; x: number; y: number }>();
  private maxTouchCount = 0;
  private multiTouchStartTime = 0;
  private multiTouchMoved = false;
  private isPinching = false;
  private prevPinchDist = 0;
  private prevPinchMid: { x: number; y: number } | null = null;
  private touchStrokeStartTime = 0;
  private touchStrokeStartPt: StrokePoint | null = null;
  private touchStrokeTravel = 0;
  private longPressTimer: number | null = null;
  private longPressAnchor: { x: number; y: number; pt: StrokePoint } | null = null;

  constructor(callbacks: CanvasEngineCallbacks = {}) {
    this.callbacks = callbacks;
    this.strokeBaseCanvas = createOffscreenCanvas(this.width, this.height);
    this.strokeBaseCtx = get2DContext(this.strokeBaseCanvas);
    this.strokeCanvas = createOffscreenCanvas(this.width, this.height);
    this.strokeCtx = get2DContext(this.strokeCanvas);
    this.thumbCanvas = createOffscreenCanvas(THUMB_W, THUMB_H);
    this.thumbCtx = get2DContext(this.thumbCanvas);

    const layer = this.createLayerObject(1, 'เลเยอร์ 1', true, 100, false);
    this.layers.push(layer);
    this.activeLayerId = layer.id;
  }

  public setCallbacks(callbacks: CanvasEngineCallbacks): void {
    this.callbacks = callbacks;
  }

  public attach(canvas: HTMLCanvasElement): void {
    if (this.displayCanvas === canvas) return;
    this.detach();

    canvas.width = this.width;
    canvas.height = this.height;
    this.displayCanvas = canvas;
    this.displayCtx = get2DContext(canvas);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerUp);
    canvas.addEventListener('pointerenter', this.handlePointerHover);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('contextmenu', this.handleContextMenu);

    this.renderRectNow({ x: 0, y: 0, w: this.width, h: this.height });
    this.emitHistory();
    this.emitLayers();
  }

  public detach(): void {
    this.cancelLongPressTimer();
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.pendingRenderRect = null;

    if (this.displayCanvas) {
      this.displayCanvas.removeEventListener('pointerdown', this.handlePointerDown);
      this.displayCanvas.removeEventListener('pointermove', this.handlePointerMove);
      this.displayCanvas.removeEventListener('pointerup', this.handlePointerUp);
      this.displayCanvas.removeEventListener('pointercancel', this.handlePointerUp);
      this.displayCanvas.removeEventListener('pointerenter', this.handlePointerHover);
      this.displayCanvas.removeEventListener('pointerleave', this.handlePointerLeave);
      this.displayCanvas.removeEventListener('contextmenu', this.handleContextMenu);
    }
    this.displayCanvas = null;
    this.displayCtx = null;
    this.activePointerId = null;
    this.isStroking = false;
    this.activeMode = 'none';
    this.activeTouches.clear();
    if (this.fillWorker) {
      this.fillWorker.terminate();
      this.fillWorker = null;
    }
  }

  public isCurrentlyStroking(): boolean {
    return this.isStroking;
  }

  public getLatestStrokeSeq(): number {
    return this.strokeSeq;
  }

  // ---- Settings ----

  public setTool(tool: ToolType): void {
    this.style.tool = tool;
  }

  public setBrush(brush: BrushPreset): void {
    this.style.brush = brush;
  }

  public setEraserMode(mode: EraserMode): void {
    this.style.eraserMode = mode;
  }

  public setColor(hex: string): void {
    this.style.color = hex;
  }

  public setSize(size: number): void {
    this.style.size = Math.max(1, Math.min(200, Math.round(size)));
  }

  public setOpacity(opacity: number): void {
    this.style.opacity = Math.max(0.01, Math.min(1, opacity));
  }

  public setStabilizer(stabilizer: number): void {
    this.style.stabilizer = Math.max(0, Math.min(10, Math.round(stabilizer)));
  }

  public setFillTolerance(tolerance: number): void {
    this.fillTolerance = Math.max(0, Math.min(100, Math.round(tolerance)));
  }

  public setFillSampleAllLayers(sampleAll: boolean): void {
    this.fillSampleAllLayers = sampleAll;
  }

  public setShapeKind(kind: ShapeKind): void {
    this.shapeKind = kind;
  }

  public setShapeFilled(filled: boolean): void {
    this.shapeFilled = filled;
  }

  public setSpacePanning(active: boolean): void {
    this.spacePanning = active;
  }

  public setMirrored(mirrored: boolean): void {
    this.mirrored = mirrored;
  }

  public setStylusOnly(enabled: boolean): void {
    this.stylusOnly = enabled;
  }

  public setLongPressEyedropper(enabled: boolean): void {
    this.longPressEyedropper = enabled;
  }

  public setBackgroundColor(hex: string, recordHistory = true): boolean {
    const upper = hex.toUpperCase();
    if (this.backgroundColor === upper) return false;
    const before = this.backgroundColor;
    this.backgroundColor = upper;
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    if (recordHistory) {
      this.pushHistory({ kind: 'background_color', before, after: upper });
      this.emitHistory();
      this.callbacks.onSyncOperations?.([
        { type: 'control', msg: { type: 'set_background', color: upper } },
      ]);
    }
    this.emitLayers();
    return true;
  }

  public getBackgroundColor(): string {
    return this.backgroundColor;
  }

  // ---- Layer Management (All Undoable & Synced!) ----

  public getLayersInfo(): LayerInfo[] {
    return this.layers.map((l) => ({
      id: l.id,
      name: l.name,
      visible: l.visible,
      opacity: Math.round(l.opacity * 100),
      alphaLock: l.alphaLock,
      thumbnailUrl: l.thumbnailUrl,
    }));
  }

  public getActiveLayerId(): number {
    return this.activeLayerId;
  }

  public getLayerCanvas(id: number): HTMLCanvasElement | null {
    return this.getLayerById(id)?.canvas ?? null;
  }

  public setActiveLayer(id: number): void {
    if (this.isStroking) return;
    if (!this.getLayerById(id)) return;
    this.activeLayerId = id;
    this.emitLayers();
  }

  public addLayer(name?: string): { id: number; insertIndex: number; name: string } | null {
    if (this.isStroking || this.layers.length >= MAX_LAYERS) return null;
    const id = this.allocateLayerId();
    if (id === null) return null;

    const prevActiveId = this.activeLayerId;
    const activeIdx = this.layers.findIndex((l) => l.id === this.activeLayerId);
    const insertIndex = activeIdx >= 0 ? activeIdx + 1 : this.layers.length;
    const label = name?.trim() || `เลเยอร์ ${id}`;
    const layer = this.createLayerObject(id, label, true, 100, false);
    this.layers.splice(insertIndex, 0, layer);
    this.activeLayerId = layer.id;

    this.pushHistory({
      kind: 'layer_add',
      layer: this.saveLayerState(layer),
      insertIndex,
      prevActiveId,
    });
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      {
        type: 'control',
        msg: { type: 'layer_add', layer_id: id, insert_index: insertIndex, name: label },
      },
    ]);
    return { id, insertIndex, name: label };
  }

  public duplicateLayer(sourceId?: number): { id: number; insertIndex: number; name: string } | null {
    if (this.isStroking || this.layers.length >= MAX_LAYERS) return null;
    const src = this.getLayerById(sourceId ?? this.activeLayerId);
    if (!src) return null;
    const newId = this.allocateLayerId();
    if (newId === null) return null;

    const prevActiveId = this.activeLayerId;
    const srcIdx = this.layers.findIndex((l) => l.id === src.id);
    const insertIndex = srcIdx + 1;
    const label = `${src.name} (สำเนา)`.slice(0, 28);
    const opacityPct = Math.round(src.opacity * 100);
    const copy = this.createLayerObject(newId, label, src.visible, opacityPct, src.alphaLock);
    copy.ctx.drawImage(src.canvas, 0, 0);
    this.updateThumbnail(copy);

    this.layers.splice(insertIndex, 0, copy);
    this.activeLayerId = copy.id;
    this.nextSeq();

    this.pushHistory({
      kind: 'layer_add',
      layer: this.saveLayerState(copy),
      insertIndex,
      prevActiveId,
    });
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      {
        type: 'control',
        msg: { type: 'layer_add', layer_id: copy.id, insert_index: insertIndex, name: label },
      },
      {
        type: 'control',
        msg: {
          type: 'layer_update',
          layer_id: copy.id,
          visible: copy.visible,
          opacity: opacityPct,
          alpha_lock: copy.alphaLock,
        },
      },
      {
        type: 'layer_replace',
        layerId: copy.id,
        strokeSeq: this.strokeSeq,
        canvas: copy.canvas,
      },
    ]);
    return { id: copy.id, insertIndex, name: label };
  }

  public deleteLayer(id: number): boolean {
    if (this.isStroking || this.layers.length <= 1) return false;
    const idx = this.layers.findIndex((l) => l.id === id);
    if (idx < 0) return false;

    const target = this.layers[idx];
    const prevActiveId = this.activeLayerId;
    const saved = this.saveLayerState(target);

    this.layers.splice(idx, 1);
    const nextActiveId =
      this.activeLayerId === id
        ? this.layers[Math.max(0, Math.min(idx - 1, this.layers.length - 1))].id
        : this.activeLayerId;
    this.activeLayerId = nextActiveId;

    this.pushHistory({
      kind: 'layer_delete',
      layer: saved,
      deletedIndex: idx,
      prevActiveId,
      nextActiveId,
    });
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      { type: 'control', msg: { type: 'layer_delete', layer_id: id } },
    ]);
    return true;
  }

  public moveLayer(id: number, direction: 'up' | 'down'): number[] | null {
    if (this.isStroking) return null;
    const idx = this.layers.findIndex((l) => l.id === id);
    if (idx < 0) return null;
    const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
    if (targetIdx < 0 || targetIdx >= this.layers.length) return null;

    const beforeOrder = this.layers.map((l) => l.id);
    const [moved] = this.layers.splice(idx, 1);
    this.layers.splice(targetIdx, 0, moved);
    const afterOrder = this.layers.map((l) => l.id);

    this.pushHistory({ kind: 'layer_reorder', beforeOrder, afterOrder });
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      { type: 'control', msg: { type: 'layer_reorder', layer_ids: afterOrder } },
    ]);
    return afterOrder;
  }

  public reorderLayersByIds(newBottomToTopIds: number[]): boolean {
    if (this.isStroking || newBottomToTopIds.length !== this.layers.length) return false;
    const beforeOrder = this.layers.map((l) => l.id);
    if (beforeOrder.every((id, i) => id === newBottomToTopIds[i])) return false;

    const byId = new Map(this.layers.map((l) => [l.id, l]));
    const next: EngineLayer[] = [];
    for (const id of newBottomToTopIds) {
      const l = byId.get(id);
      if (!l) return false;
      next.push(l);
    }
    this.layers = next;
    this.pushHistory({
      kind: 'layer_reorder',
      beforeOrder,
      afterOrder: [...newBottomToTopIds],
    });
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      { type: 'control', msg: { type: 'layer_reorder', layer_ids: [...newBottomToTopIds] } },
    ]);
    return true;
  }

  public updateLayer(
    id: number,
    patch: { name?: string; visible?: boolean; opacityPct?: number; alphaLock?: boolean },
    options: { recordHistory?: boolean; beforeOverride?: LayerPropsSnapshot } = {}
  ): boolean {
    const layer = this.getLayerById(id);
    if (!layer) return false;
    const recordHistory = options.recordHistory ?? true;
    const before: LayerPropsSnapshot = options.beforeOverride ?? this.getPropsSnapshot(layer);

    let needRender = false;
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (trimmed) layer.name = trimmed;
    }
    if (patch.visible !== undefined && layer.visible !== patch.visible) {
      layer.visible = patch.visible;
      needRender = true;
    }
    if (patch.opacityPct !== undefined) {
      const clamped = Math.max(0, Math.min(100, Math.round(patch.opacityPct))) / 100;
      if (layer.opacity !== clamped) {
        layer.opacity = clamped;
        needRender = true;
      }
    }
    if (patch.alphaLock !== undefined) {
      layer.alphaLock = patch.alphaLock;
    }

    const after = this.getPropsSnapshot(layer);
    if (needRender) {
      this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    }
    if (recordHistory && !sameProps(before, after)) {
      this.pushHistory({ kind: 'layer_props', layerId: layer.id, before, after });
      this.emitHistory();
    }
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      {
        type: 'control',
        msg: {
          type: 'layer_update',
          layer_id: layer.id,
          name: patch.name !== undefined ? layer.name : undefined,
          visible: patch.visible !== undefined ? layer.visible : undefined,
          opacity: patch.opacityPct !== undefined ? after.opacity : undefined,
          alpha_lock: patch.alphaLock !== undefined ? layer.alphaLock : undefined,
        },
      },
    ]);
    return true;
  }

  public mergeLayerDown(id: number): { sourceId: number; targetId: number } | null {
    if (this.isStroking) return null;
    const idx = this.layers.findIndex((l) => l.id === id);
    if (idx <= 0) return null;

    const prevActiveId = this.activeLayerId;
    const source = this.layers[idx];
    const target = this.layers[idx - 1];

    const sourceLayer = this.saveLayerState(source);
    const targetBefore = target.ctx.getImageData(0, 0, this.width, this.height);

    if (source.visible && source.opacity > 0) {
      target.ctx.save();
      target.ctx.globalCompositeOperation = 'source-over';
      target.ctx.globalAlpha = source.opacity;
      target.ctx.drawImage(source.canvas, 0, 0);
      target.ctx.restore();
    }
    const targetAfter = target.ctx.getImageData(0, 0, this.width, this.height);

    this.layers.splice(idx, 1);
    this.activeLayerId = target.id;
    this.updateThumbnail(target);
    this.nextSeq();

    // Record full undoable merge entry WITHOUT wiping prior history!
    this.pushHistory({
      kind: 'layer_merge',
      sourceLayer,
      sourceIndex: idx,
      targetId: target.id,
      targetBefore,
      targetAfter,
      prevActiveId,
    });

    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onSyncOperations?.([
      {
        type: 'control',
        msg: { type: 'layer_merge', source_id: source.id, target_id: target.id },
      },
      {
        type: 'layer_replace',
        layerId: target.id,
        strokeSeq: this.strokeSeq,
        canvas: target.canvas,
      },
    ]);
    return { sourceId: source.id, targetId: target.id };
  }

  // ---- Self-Restore (F5 Reconnect) ----

  public applySyncMeta(meta: CanvasMetaMsg): void {
    const existingById = new Map<number, EngineLayer>();
    for (const l of this.layers) existingById.set(l.id, l);

    const nextLayers: EngineLayer[] = [];
    for (const m of meta.layers) {
      const prev = existingById.get(m.id);
      if (prev) {
        prev.name = m.name;
        prev.visible = m.visible;
        prev.opacity = Math.max(0, Math.min(100, m.opacity)) / 100;
        prev.alphaLock = Boolean(m.alpha_lock);
        nextLayers.push(prev);
      } else {
        nextLayers.push(
          this.createLayerObject(m.id, m.name, m.visible, m.opacity, Boolean(m.alpha_lock))
        );
      }
    }
    if (nextLayers.length === 0) {
      nextLayers.push(this.createLayerObject(1, 'เลเยอร์ 1', true, 100, false));
    }

    this.layers = nextLayers;
    this.backgroundColor = meta.background_color.toUpperCase();
    if (!this.getLayerById(this.activeLayerId)) {
      this.activeLayerId = this.layers[this.layers.length - 1].id;
    }
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitLayers();
  }

  public applySyncLayerImage(
    layerId: number,
    strokeSeq: number,
    source: ImageBitmap | HTMLImageElement
  ): void {
    let layer = this.getLayerById(layerId);
    if (!layer) {
      layer = this.createLayerObject(layerId, `เลเยอร์ ${layerId}`, true, 100, false);
      this.layers.push(layer);
    }
    layer.ctx.clearRect(0, 0, this.width, this.height);
    layer.ctx.drawImage(source, 0, 0, this.width, this.height);
    if (strokeSeq > this.strokeSeq || this.strokeSeq - strokeSeq > 32768) {
      this.strokeSeq = strokeSeq;
    }
    this.updateThumbnail(layer);
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitLayers();
  }

  public applySyncBinaryFrame(frame: DecodedBinaryFrame): void {
    if (frame.op === OP_STROKE_BEGIN) {
      let layer = this.getLayerById(frame.layerId);
      if (!layer) {
        layer = this.createLayerObject(frame.layerId, `เลเยอร์ ${frame.layerId}`, true, 100, false);
        this.layers.push(layer);
      }
      this.replayLayerId = frame.layerId;
      this.replayStyle = {
        tool: frame.tool,
        brush: frame.brush,
        eraserMode: frame.eraserMode,
        color: frame.color,
        size: frame.size,
        opacity: frame.opacity,
        stabilizer: 0,
        seed: frame.seed,
        alphaLock: Boolean(frame.alphaLock),
      };
      this.replayPrng = mulberry32(frame.seed);
      this.replayLastPt = null;
      this.replayLastMid = null;
      this.replayCarry = { carry: 0 };
      if (frame.strokeSeq > this.strokeSeq || this.strokeSeq - frame.strokeSeq > 32768) {
        this.strokeSeq = frame.strokeSeq;
      }
      this.strokeBaseCtx.clearRect(0, 0, this.width, this.height);
      this.strokeBaseCtx.drawImage(layer.canvas, 0, 0);
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      return;
    }

    if (frame.op === OP_STROKE_POINTS && this.replayStyle) {
      const layer = this.getLayerById(this.replayLayerId);
      if (!layer) return;
      let batch: DirtyRect | null = null;
      for (const pt of frame.points) {
        if (!this.replayLastPt || !this.replayLastMid) {
          this.replayLastPt = { ...pt };
          this.replayLastMid = { ...pt };
          stampDab(this.strokeCtx, pt.x, pt.y, pt.pressure, this.replayStyle, this.replayPrng);
          batch = mergeDirtyRects(batch, expandDirtyRect(null, pt.x, pt.y, getDabPad(this.replayStyle)));
          continue;
        }
        const mid: StrokePoint = {
          x: (this.replayLastPt.x + pt.x) / 2,
          y: (this.replayLastPt.y + pt.y) / 2,
          pressure: (this.replayLastPt.pressure + pt.pressure) / 2,
        };
        const seg = drawQuadraticSegment(
          this.strokeCtx,
          this.replayLastMid,
          this.replayLastPt,
          mid,
          this.replayStyle,
          this.replayPrng,
          this.replayCarry
        );
        if (seg) batch = mergeDirtyRects(batch, seg);
        this.replayLastPt = pt;
        this.replayLastMid = mid;
      }
      if (batch) {
        this.applyStrokePatch(layer, batch, this.replayStyle);
        this.scheduleRender(batch);
      }
      return;
    }

    if (frame.op === OP_STROKE_END && this.replayStyle) {
      const layer = this.getLayerById(this.replayLayerId);
      if (layer && this.replayLastPt && this.replayLastMid) {
        const seg = drawQuadraticSegment(
          this.strokeCtx,
          this.replayLastMid,
          this.replayLastPt,
          this.replayLastPt,
          this.replayStyle,
          this.replayPrng,
          this.replayCarry
        );
        if (seg) {
          this.applyStrokePatch(layer, seg, this.replayStyle);
          this.scheduleRender(seg);
        }
      }
      if (layer) {
        this.updateThumbnail(layer);
        this.emitLayers();
      }
      this.replayStyle = null;
      this.replayLastPt = null;
      this.replayLastMid = null;
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
    }
  }

  // ---- Unified Undo / Redo ----

  public getHistorySnapshot(): HistorySnapshot {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  public undo(): boolean {
    if (this.isStroking || this.undoStack.length === 0) return false;
    const entry = this.undoStack.pop()!;
    this.redoStack.push(entry);
    this.applyHistoryEntry(entry, 'undo');
    this.emitHistory();
    this.emitLayers();
    return true;
  }

  public redo(): boolean {
    if (this.isStroking || this.redoStack.length === 0) return false;
    const entry = this.redoStack.pop()!;
    this.undoStack.push(entry);
    this.applyHistoryEntry(entry, 'redo');
    this.emitHistory();
    this.emitLayers();
    return true;
  }

  private applyHistoryEntry(entry: HistoryEntry, direction: 'undo' | 'redo'): void {
    const isUndo = direction === 'undo';
    this.nextSeq();
    const ops: SyncOperation[] = [];

    switch (entry.kind) {
      case 'pixel_patch': {
        const layer = this.getLayerById(entry.layerId);
        if (!layer) return;
        layer.ctx.putImageData(isUndo ? entry.before : entry.after, entry.x, entry.y);
        this.updateThumbnail(layer);
        this.scheduleRender({
          minX: entry.x,
          minY: entry.y,
          maxX: entry.x + entry.w,
          maxY: entry.y + entry.h,
        });
        ops.push({
          type: 'layer_replace',
          layerId: layer.id,
          strokeSeq: this.strokeSeq,
          canvas: layer.canvas,
        });
        break;
      }

      case 'layer_add': {
        if (isUndo) {
          const idx = this.layers.findIndex((l) => l.id === entry.layer.id);
          if (idx >= 0) this.layers.splice(idx, 1);
          this.activeLayerId = this.getLayerById(entry.prevActiveId)
            ? entry.prevActiveId
            : (this.layers[0]?.id ?? 1);
          ops.push({ type: 'control', msg: { type: 'layer_delete', layer_id: entry.layer.id } });
        } else {
          const restored = this.createLayerFromSaved(entry.layer);
          const idx = Math.max(0, Math.min(this.layers.length, entry.insertIndex));
          this.layers.splice(idx, 0, restored);
          this.activeLayerId = restored.id;
          ops.push(
            {
              type: 'control',
              msg: {
                type: 'layer_add',
                layer_id: restored.id,
                insert_index: idx,
                name: restored.name,
              },
            },
            {
              type: 'control',
              msg: {
                type: 'layer_update',
                layer_id: restored.id,
                visible: restored.visible,
                opacity: entry.layer.opacity,
                alpha_lock: restored.alphaLock,
              },
            },
            {
              type: 'layer_replace',
              layerId: restored.id,
              strokeSeq: this.strokeSeq,
              canvas: restored.canvas,
            }
          );
        }
        this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
        break;
      }

      case 'layer_delete': {
        if (isUndo) {
          const restored = this.createLayerFromSaved(entry.layer);
          const idx = Math.max(0, Math.min(this.layers.length, entry.deletedIndex));
          this.layers.splice(idx, 0, restored);
          this.activeLayerId = entry.prevActiveId;
          ops.push(
            {
              type: 'control',
              msg: {
                type: 'layer_add',
                layer_id: restored.id,
                insert_index: idx,
                name: restored.name,
              },
            },
            {
              type: 'control',
              msg: {
                type: 'layer_update',
                layer_id: restored.id,
                visible: restored.visible,
                opacity: entry.layer.opacity,
                alpha_lock: restored.alphaLock,
              },
            },
            {
              type: 'layer_replace',
              layerId: restored.id,
              strokeSeq: this.strokeSeq,
              canvas: restored.canvas,
            }
          );
        } else {
          const idx = this.layers.findIndex((l) => l.id === entry.layer.id);
          if (idx >= 0 && this.layers.length > 1) this.layers.splice(idx, 1);
          this.activeLayerId = this.getLayerById(entry.nextActiveId)
            ? entry.nextActiveId
            : (this.layers[0]?.id ?? 1);
          ops.push({ type: 'control', msg: { type: 'layer_delete', layer_id: entry.layer.id } });
        }
        this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
        break;
      }

      case 'layer_merge': {
        if (isUndo) {
          const target = this.getLayerById(entry.targetId);
          if (target) {
            target.ctx.putImageData(entry.targetBefore, 0, 0);
            this.updateThumbnail(target);
          }
          const sourceRestored = this.createLayerFromSaved(entry.sourceLayer);
          const insertIdx = Math.max(0, Math.min(this.layers.length, entry.sourceIndex));
          this.layers.splice(insertIdx, 0, sourceRestored);
          this.activeLayerId = entry.prevActiveId;

          ops.push({
            type: 'control',
            msg: {
              type: 'layer_add',
              layer_id: sourceRestored.id,
              insert_index: insertIdx,
              name: sourceRestored.name,
            },
          });
          ops.push({
            type: 'control',
            msg: {
              type: 'layer_update',
              layer_id: sourceRestored.id,
              visible: sourceRestored.visible,
              opacity: entry.sourceLayer.opacity,
              alpha_lock: sourceRestored.alphaLock,
            },
          });
          if (target) {
            ops.push({
              type: 'layer_replace',
              layerId: target.id,
              strokeSeq: this.strokeSeq,
              canvas: target.canvas,
            });
          }
          ops.push({
            type: 'layer_replace',
            layerId: sourceRestored.id,
            strokeSeq: this.strokeSeq,
            canvas: sourceRestored.canvas,
          });
        } else {
          const target = this.getLayerById(entry.targetId);
          if (target) {
            target.ctx.putImageData(entry.targetAfter, 0, 0);
            this.updateThumbnail(target);
          }
          const srcIdx = this.layers.findIndex((l) => l.id === entry.sourceLayer.id);
          if (srcIdx >= 0) this.layers.splice(srcIdx, 1);
          this.activeLayerId = entry.targetId;
          ops.push({
            type: 'control',
            msg: {
              type: 'layer_merge',
              source_id: entry.sourceLayer.id,
              target_id: entry.targetId,
            },
          });
          if (target) {
            ops.push({
              type: 'layer_replace',
              layerId: target.id,
              strokeSeq: this.strokeSeq,
              canvas: target.canvas,
            });
          }
        }
        this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
        break;
      }

      case 'layer_reorder': {
        const order = isUndo ? entry.beforeOrder : entry.afterOrder;
        const byId = new Map(this.layers.map((l) => [l.id, l]));
        const next: EngineLayer[] = [];
        for (const id of order) {
          const l = byId.get(id);
          if (l) next.push(l);
        }
        if (next.length === this.layers.length) {
          this.layers = next;
          this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
          ops.push({ type: 'control', msg: { type: 'layer_reorder', layer_ids: [...order] } });
        }
        break;
      }

      case 'layer_props': {
        const layer = this.getLayerById(entry.layerId);
        if (!layer) return;
        const snap = isUndo ? entry.before : entry.after;
        layer.name = snap.name;
        layer.visible = snap.visible;
        layer.opacity = snap.opacity / 100;
        layer.alphaLock = snap.alphaLock;
        this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
        ops.push({
          type: 'control',
          msg: {
            type: 'layer_update',
            layer_id: layer.id,
            name: snap.name,
            visible: snap.visible,
            opacity: snap.opacity,
            alpha_lock: snap.alphaLock,
          },
        });
        break;
      }

      case 'background_color': {
        const color = isUndo ? entry.before : entry.after;
        this.backgroundColor = color;
        this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
        ops.push({ type: 'control', msg: { type: 'set_background', color } });
        break;
      }
    }

    if (ops.length > 0) {
      this.callbacks.onSyncOperations?.(ops);
    }
  }

  public clearActiveLayer(): void {
    if (this.isStroking) return;
    const layer = this.getActiveLayer();
    if (!layer) return;

    const before = layer.ctx.getImageData(0, 0, this.width, this.height);
    layer.ctx.clearRect(0, 0, this.width, this.height);
    const after = layer.ctx.getImageData(0, 0, this.width, this.height);

    this.nextSeq();
    this.pushHistory({
      kind: 'pixel_patch',
      layerId: layer.id,
      x: 0,
      y: 0,
      w: this.width,
      h: this.height,
      before,
      after,
    });
    this.updateThumbnail(layer);

    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
    this.emitHistory();
    this.emitLayers();
    this.callbacks.onLayerReplacedSync?.({
      layerId: layer.id,
      strokeSeq: this.strokeSeq,
      canvas: layer.canvas,
    });
  }

  public async exportPNG(): Promise<Blob | null> {
    const out = createOffscreenCanvas(this.width, this.height);
    const ctx = get2DContext(out);
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(0, 0, this.width, this.height);
    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
    return new Promise((resolve) => {
      out.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  // ---- Local Stroke Lifecycle ----

  public beginStroke(point: StrokePoint, styleOverride?: Partial<StrokeStyle>): void {
    const layer = this.getActiveLayer();
    if (!layer) return;

    const tool = styleOverride?.tool ?? this.style.tool;
    if (layer.alphaLock && tool === 'eraser') {
      this.callbacks.onGestureNotice?.('เลเยอร์นี้ล็อกความโปร่งใส (α) อยู่ — ปลดล็อกเพื่อใช้ยางลบ');
      return;
    }

    this.nextSeq();
    const seed = styleOverride?.seed ?? randomSeed();
    this.activeStyle = {
      ...this.style,
      ...styleOverride,
      seed,
      alphaLock: layer.alphaLock,
    };
    this.activeStrokeLayerId = layer.id;
    this.prng = mulberry32(seed);
    this.isStroking = true;
    this.spacingCarry = { carry: 0 };
    this.strokeDirtyBounds = null;

    this.strokeBaseCtx.clearRect(0, 0, this.width, this.height);
    this.strokeBaseCtx.drawImage(layer.canvas, 0, 0);
    this.strokeCtx.clearRect(0, 0, this.width, this.height);

    this.smoothX = point.x;
    this.smoothY = point.y;
    this.smoothP = point.pressure;
    this.lastPt = { ...point };
    this.lastMid = { ...point };

    stampDab(this.strokeCtx, point.x, point.y, point.pressure, this.activeStyle, this.prng);
    const pad = getDabPad(this.activeStyle);
    const segRect = expandDirtyRect(null, point.x, point.y, pad);
    this.applyStrokePatch(layer, segRect, this.activeStyle);
    this.strokeDirtyBounds = mergeDirtyRects(this.strokeDirtyBounds, segRect);
    this.scheduleRender(segRect);

    this.callbacks.onStrokeBeginSync?.({
      layerId: layer.id,
      style: { ...this.activeStyle },
      strokeSeq: this.strokeSeq,
      firstPoint: { ...point },
    });
  }

  public moveStroke(points: StrokePoint[]): void {
    if (!this.isStroking || !this.activeStyle || !this.lastPt || !this.lastMid) return;
    const layer = this.getLayerById(this.activeStrokeLayerId);
    if (!layer) return;

    const style = this.activeStyle;
    const alpha = Math.max(0.18, 1 - style.stabilizer * 0.075);
    let batchBounds: DirtyRect | null = null;
    const syncPoints: StrokePoint[] = [];

    for (const raw of points) {
      this.smoothX += (raw.x - this.smoothX) * alpha;
      this.smoothY += (raw.y - this.smoothY) * alpha;
      this.smoothP += (raw.pressure - this.smoothP) * alpha;

      const cur: StrokePoint = {
        x: this.smoothX,
        y: this.smoothY,
        pressure: this.smoothP,
      };
      const mid: StrokePoint = {
        x: (this.lastPt.x + cur.x) / 2,
        y: (this.lastPt.y + cur.y) / 2,
        pressure: (this.lastPt.pressure + cur.pressure) / 2,
      };

      const segRect = drawQuadraticSegment(
        this.strokeCtx,
        this.lastMid,
        this.lastPt,
        mid,
        style,
        this.prng,
        this.spacingCarry
      );

      if (segRect) {
        batchBounds = mergeDirtyRects(batchBounds, segRect);
      }

      this.lastPt = cur;
      this.lastMid = mid;
      syncPoints.push(cur);
    }

    if (batchBounds) {
      this.applyStrokePatch(layer, batchBounds, style);
      this.strokeDirtyBounds = mergeDirtyRects(this.strokeDirtyBounds, batchBounds);
      this.scheduleRender(batchBounds);
    }

    if (syncPoints.length > 0) {
      this.callbacks.onStrokePointsSync?.(syncPoints);
    }
  }

  public endStroke(finalPoint?: StrokePoint): void {
    if (!this.isStroking || !this.activeStyle) return;
    const layer = this.getLayerById(this.activeStrokeLayerId);
    const style = this.activeStyle;

    if (layer && this.lastPt && this.lastMid) {
      const target = finalPoint ?? this.lastPt;
      const segRect = drawQuadraticSegment(
        this.strokeCtx,
        this.lastMid,
        this.lastPt,
        target,
        style,
        this.prng,
        this.spacingCarry
      );
      if (segRect) {
        this.applyStrokePatch(layer, segRect, style);
        this.strokeDirtyBounds = mergeDirtyRects(this.strokeDirtyBounds, segRect);
        this.scheduleRender(segRect);
      }
      if (finalPoint) {
        this.callbacks.onStrokePointsSync?.([{ ...finalPoint }]);
      }
    }

    const intRect = clampIntRect(this.strokeDirtyBounds, this.width, this.height);
    if (layer && intRect) {
      const before = this.strokeBaseCtx.getImageData(intRect.x, intRect.y, intRect.w, intRect.h);
      const after = layer.ctx.getImageData(intRect.x, intRect.y, intRect.w, intRect.h);
      this.pushHistory({
        kind: 'pixel_patch',
        layerId: layer.id,
        x: intRect.x,
        y: intRect.y,
        w: intRect.w,
        h: intRect.h,
        before,
        after,
      });
      this.updateThumbnail(layer);
      this.emitHistory();
      this.emitLayers();
      if (style.tool === 'brush') {
        this.callbacks.onColorUsed?.(style.color);
      }
    }

    this.callbacks.onStrokeEndSync?.({
      layerId: this.activeStrokeLayerId,
      strokeSeq: this.strokeSeq,
    });

    this.isStroking = false;
    this.activeStyle = null;
    this.lastPt = null;
    this.lastMid = null;
    this.strokeDirtyBounds = null;
    this.strokeCtx.clearRect(0, 0, this.width, this.height);
  }

  // ---- Internal Helpers ----

  private nextSeq(): void {
    this.strokeSeq = ((this.strokeSeq + 1) & 0xffff) || 1;
  }

  private getPropsSnapshot(layer: EngineLayer): LayerPropsSnapshot {
    return {
      name: layer.name,
      visible: layer.visible,
      opacity: Math.round(layer.opacity * 100),
      alphaLock: layer.alphaLock,
    };
  }

  private saveLayerState(layer: EngineLayer): SavedLayerState {
    return {
      id: layer.id,
      ...this.getPropsSnapshot(layer),
      image: layer.ctx.getImageData(0, 0, this.width, this.height),
    };
  }

  private createLayerFromSaved(saved: SavedLayerState): EngineLayer {
    const layer = this.createLayerObject(
      saved.id,
      saved.name,
      saved.visible,
      saved.opacity,
      saved.alphaLock
    );
    layer.ctx.putImageData(saved.image, 0, 0);
    this.updateThumbnail(layer);
    return layer;
  }

  private createLayerObject(
    id: number,
    name: string,
    visible: boolean,
    opacityPct: number,
    alphaLock: boolean
  ): EngineLayer {
    const canvas = createOffscreenCanvas(this.width, this.height);
    const layer: EngineLayer = {
      id,
      name,
      visible,
      opacity: Math.max(0, Math.min(100, opacityPct)) / 100,
      alphaLock,
      canvas,
      ctx: get2DContext(canvas),
      thumbnailUrl: '',
    };
    this.updateThumbnail(layer);
    return layer;
  }

  private updateThumbnail(layer: EngineLayer): void {
    this.thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
    this.thumbCtx.drawImage(layer.canvas, 0, 0, THUMB_W, THUMB_H);
    try {
      layer.thumbnailUrl = this.thumbCanvas.toDataURL('image/png');
    } catch {
      // Ignore rare export errors.
    }
  }

  private allocateLayerId(): number | null {
    const used = new Set(this.layers.map((l) => l.id));
    for (let id = 1; id <= 250; id++) {
      if (!used.has(id)) return id;
    }
    return null;
  }

  private getActiveLayer(): EngineLayer | undefined {
    return this.getLayerById(this.activeLayerId) ?? this.layers[0];
  }

  private getLayerById(id: number): EngineLayer | undefined {
    return this.layers.find((l) => l.id === id);
  }

  private pushHistory(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_UNDO_STEPS) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  private emitHistory(): void {
    this.callbacks.onHistoryChange?.(this.getHistorySnapshot());
  }

  private emitLayers(): void {
    this.callbacks.onLayersChange?.(this.getLayersInfo(), this.activeLayerId, this.backgroundColor);
  }

  private applyStrokePatch(layer: EngineLayer, dirty: DirtyRect, style: StrokeStyle): void {
    const r = clampIntRect(dirty, this.width, this.height);
    if (!r) return;

    const ctx = layer.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.clearRect(r.x, r.y, r.w, r.h);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.strokeBaseCanvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);

    const useAlphaLock = Boolean(style.alphaLock ?? layer.alphaLock);
    if (style.tool === 'eraser') {
      if (useAlphaLock) {
        ctx.restore();
        return;
      }
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = Math.max(0.01, Math.min(1, style.opacity));
    } else {
      ctx.globalCompositeOperation = useAlphaLock ? 'source-atop' : 'source-over';
      ctx.globalAlpha = getEffectiveCompositeOpacity(style);
    }
    ctx.drawImage(this.strokeCanvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  private scheduleRender(dirty: DirtyRect): void {
    this.pendingRenderRect = mergeDirtyRects(this.pendingRenderRect, dirty);
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      const r = clampIntRect(this.pendingRenderRect, this.width, this.height);
      this.pendingRenderRect = null;
      if (r) {
        this.renderRectNow(r);
      }
    });
  }

  private renderRectNow(r: IntRect): void {
    const ctx = this.displayCtx;
    if (!ctx) return;

    ctx.save();
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(r.x, r.y, r.w, r.h);

    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    }
    ctx.restore();
  }

  private mapPointerToLogical(e: PointerEvent): StrokePoint | null {
    if (!this.displayCanvas) return null;
    const rect = this.displayCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rawNormX = (e.clientX - rect.left) / rect.width;
    const normX = this.mirrored ? 1 - rawNormX : rawNormX;
    const normY = (e.clientY - rect.top) / rect.height;
    return {
      x: normX * this.width,
      y: normY * this.height,
      pressure: normalizePointerPressure(e),
    };
  }

  private emitCursor(e: PointerEvent, visible: boolean): void {
    const showBrushRing =
      visible &&
      !this.spacePanning &&
      (this.style.tool === 'brush' || this.style.tool === 'eraser' || this.activeMode === 'resize_brush') &&
      this.activeMode !== 'pan' &&
      this.activeMode !== 'eyedropper' &&
      this.activeMode !== 'move';
    this.callbacks.onCursorUpdate?.({
      visible: showBrushRing,
      clientX: e.clientX,
      clientY: e.clientY,
    });
  }

  private sampleColorAt(pt: StrokePoint): string | null {
    if (!this.displayCtx) return null;
    const x = Math.max(0, Math.min(this.width - 1, Math.floor(pt.x)));
    const y = Math.max(0, Math.min(this.height - 1, Math.floor(pt.y)));
    const data = this.displayCtx.getImageData(x, y, 1, 1).data;
    const hex = rgbToHex({ r: data[0], g: data[1], b: data[2] });
    this.callbacks.onColorPicked?.(hex);
    return hex;
  }

  private ensureFillWorker(): Worker | null {
    if (this.fillWorker) return this.fillWorker;
    try {
      this.fillWorker = new Worker(new URL('./fill.worker.ts', import.meta.url), {
        type: 'module',
      });
      return this.fillWorker;
    } catch {
      return null;
    }
  }

  private runFloodFill(pt: StrokePoint): void {
    if (this.isFilling || this.isStroking) return;
    const layer = this.getActiveLayer();
    if (!layer) return;

    const targetImg = layer.ctx.getImageData(0, 0, this.width, this.height);
    let referenceData: Uint8ClampedArray;
    if (this.fillSampleAllLayers) {
      const refCanvas = createOffscreenCanvas(this.width, this.height);
      const refCtx = get2DContext(refCanvas);
      for (const l of this.layers) {
        if (!l.visible || l.opacity <= 0) continue;
        refCtx.globalAlpha = l.opacity;
        refCtx.drawImage(l.canvas, 0, 0);
      }
      referenceData = refCtx.getImageData(0, 0, this.width, this.height).data;
    } else {
      referenceData = new Uint8ClampedArray(targetImg.data);
    }

    const rgb = hexToRgb(this.style.color) ?? { r: 28, g: 25, b: 23 };
    const fillAlpha = Math.max(1, Math.min(255, Math.round(this.style.opacity * 255)));
    const fillRgba: [number, number, number, number] = [rgb.r, rgb.g, rgb.b, fillAlpha];
    const fillColorHex = this.style.color;
    const layerId = layer.id;

    const commitResult = (res: FloodFillResult) => {
      this.isFilling = false;
      this.callbacks.onFillBusyChange?.(false);
      if (!res.changed) return;

      const targetLayer = this.getLayerById(layerId);
      if (!targetLayer) return;

      const x = Math.max(0, res.minX);
      const y = Math.max(0, res.minY);
      const w = Math.min(this.width, res.maxX + 1) - x;
      const h = Math.min(this.height, res.maxY + 1) - y;
      if (w <= 0 || h <= 0) return;

      const before = targetLayer.ctx.getImageData(x, y, w, h);
      const fullResult = new ImageData(
        new Uint8ClampedArray(res.resultBuffer),
        this.width,
        this.height
      );
      targetLayer.ctx.putImageData(fullResult, 0, 0, x, y, w, h);
      const after = targetLayer.ctx.getImageData(x, y, w, h);

      this.nextSeq();
      this.pushHistory({
        kind: 'pixel_patch',
        layerId: targetLayer.id,
        x,
        y,
        w,
        h,
        before,
        after,
      });
      this.updateThumbnail(targetLayer);
      this.scheduleRender({ minX: x, minY: y, maxX: x + w, maxY: y + h });
      this.emitHistory();
      this.emitLayers();
      this.callbacks.onColorUsed?.(fillColorHex);
      this.callbacks.onLayerReplacedSync?.({
        layerId: targetLayer.id,
        strokeSeq: this.strokeSeq,
        canvas: targetLayer.canvas,
      });
    };

    const params = {
      width: this.width,
      height: this.height,
      startX: pt.x,
      startY: pt.y,
      referenceData,
      targetData: targetImg.data,
      fillRgba,
      tolerance: this.fillTolerance,
      preserveAlpha: layer.alphaLock,
    };

    this.isFilling = true;
    this.callbacks.onFillBusyChange?.(true);

    const worker = this.ensureFillWorker();
    if (!worker) {
      commitResult(scanlineFloodFill(params));
      return;
    }

    const jobId = ++this.fillJobSeq;
    const handleMessage = (ev: MessageEvent<FloodFillResult & { id: number }>) => {
      if (ev.data.id !== jobId) return;
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      commitResult(ev.data);
    };
    const handleError = () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      commitResult(scanlineFloodFill(params));
    };
    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.postMessage({ id: jobId, ...params });
  }

  private cancelLongPressTimer(): void {
    if (this.longPressTimer !== null) {
      window.clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressAnchor = null;
  }

  private abortCurrentStrokeForGesture(): void {
    if (!this.isStroking) return;
    const layer = this.getLayerById(this.activeStrokeLayerId);
    if (layer) {
      layer.ctx.clearRect(0, 0, this.width, this.height);
      layer.ctx.drawImage(this.strokeBaseCanvas, 0, 0);
      this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
      this.callbacks.onStrokeEndSync?.({
        layerId: layer.id,
        strokeSeq: this.strokeSeq,
      });
      this.callbacks.onLayerReplacedSync?.({
        layerId: layer.id,
        strokeSeq: this.strokeSeq,
        canvas: layer.canvas,
      });
    }
    this.isStroking = false;
    this.activeStyle = null;
    this.lastPt = null;
    this.lastMid = null;
    this.strokeDirtyBounds = null;
    this.strokeCtx.clearRect(0, 0, this.width, this.height);
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      this.activeTouches.set(e.pointerId, {
        startX: e.clientX,
        startY: e.clientY,
        x: e.clientX,
        y: e.clientY,
      });
      if (this.activeTouches.size === 1) {
        this.maxTouchCount = 1;
        this.multiTouchStartTime = Date.now();
        this.multiTouchMoved = false;
      } else {
        this.maxTouchCount = Math.max(this.maxTouchCount, this.activeTouches.size);
        this.cancelLongPressTimer();
      }

      if (this.activeTouches.size >= 2) {
        if (
          this.activeMode === 'stroke' &&
          Date.now() - this.touchStrokeStartTime < 220 &&
          this.touchStrokeTravel < 18
        ) {
          this.abortCurrentStrokeForGesture();
          this.activeMode = 'none';
          this.activePointerId = null;
        } else if (this.activeMode === 'shape' || this.activeMode === 'move') {
          const layer = this.getLayerById(this.activeStrokeLayerId);
          if (layer) {
            layer.ctx.clearRect(0, 0, this.width, this.height);
            layer.ctx.drawImage(this.strokeBaseCanvas, 0, 0);
            this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
          }
          this.shapeStartPt = null;
          this.shapePrevDirty = null;
          this.moveStartPt = null;
          this.activeMode = 'none';
          this.activePointerId = null;
        }
        const pts = Array.from(this.activeTouches.values());
        this.prevPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.prevPinchMid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        this.isPinching = true;
        e.preventDefault();
        return;
      }
    }

    // Stylus-only mode: single finger touch pans instead of drawing.
    if (this.stylusOnly && e.pointerType === 'touch') {
      if (this.activePointerId !== null) return;
      this.activePointerId = e.pointerId;
      this.activeMode = 'pan';
      this.panLastClient = { x: e.clientX, y: e.clientY };
      e.preventDefault();
      return;
    }

    // Desktop Shift + Alt + Drag: live horizontal brush size adjustment
    if (e.shiftKey && e.altKey && e.pointerType === 'mouse' && e.button === 0) {
      if (this.activePointerId !== null) return;
      this.activePointerId = e.pointerId;
      this.activeMode = 'resize_brush';
      this.resizeStartX = e.clientX;
      this.resizeStartSize = this.style.size;
      try {
        this.displayCanvas?.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors.
      }
      e.preventDefault();
      this.emitCursor(e, true);
      return;
    }

    // Middle mouse button, Spacebar, or Pan tool -> Pan viewport
    if (
      (e.pointerType === 'mouse' && e.button === 1) ||
      this.spacePanning ||
      this.style.tool === 'pan'
    ) {
      if (this.activePointerId !== null) return;
      this.activePointerId = e.pointerId;
      this.activeMode = 'pan';
      this.panLastClient = { x: e.clientX, y: e.clientY };
      try {
        this.displayCanvas?.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors.
      }
      e.preventDefault();
      this.emitCursor(e, false);
      return;
    }

    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (this.activePointerId !== null) return;

    const pt = this.mapPointerToLogical(e);
    if (!pt) return;

    // Eyedropper tool or Alt+click shortcut
    if (
      this.style.tool === 'eyedropper' ||
      (e.altKey &&
        (this.style.tool === 'brush' || this.style.tool === 'fill' || this.style.tool === 'shape'))
    ) {
      this.activePointerId = e.pointerId;
      this.activeMode = 'eyedropper';
      try {
        this.displayCanvas?.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors.
      }
      e.preventDefault();
      this.emitCursor(e, false);
      this.sampleColorAt(pt);
      return;
    }

    // Flood fill tool
    if (this.style.tool === 'fill') {
      e.preventDefault();
      this.emitCursor(e, false);
      this.runFloodFill(pt);
      return;
    }

    // Move layer content tool
    if (this.style.tool === 'move') {
      const layer = this.getActiveLayer();
      if (!layer) return;
      this.activePointerId = e.pointerId;
      this.activeMode = 'move';
      this.activeStrokeLayerId = layer.id;
      this.moveStartPt = { ...pt };
      this.moveOffset = { dx: 0, dy: 0 };
      this.strokeBaseCtx.clearRect(0, 0, this.width, this.height);
      this.strokeBaseCtx.drawImage(layer.canvas, 0, 0);
      try {
        this.displayCanvas?.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors.
      }
      e.preventDefault();
      this.emitCursor(e, false);
      return;
    }

    // Shape tool
    if (this.style.tool === 'shape') {
      const layer = this.getActiveLayer();
      if (!layer) return;
      this.activePointerId = e.pointerId;
      this.activeMode = 'shape';
      this.activeStrokeLayerId = layer.id;
      this.shapeStartPt = { ...pt };
      this.shapePrevDirty = null;
      this.strokeBaseCtx.clearRect(0, 0, this.width, this.height);
      this.strokeBaseCtx.drawImage(layer.canvas, 0, 0);
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      try {
        this.displayCanvas?.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors.
      }
      e.preventDefault();
      this.emitCursor(e, false);
      return;
    }

    // Default: brush / eraser stroke
    this.activePointerId = e.pointerId;
    this.activeMode = 'stroke';
    this.touchStrokeStartTime = Date.now();
    this.touchStrokeStartPt = { ...pt };
    this.touchStrokeTravel = 0;
    try {
      this.displayCanvas?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on synthetic events.
    }
    e.preventDefault();
    this.emitCursor(e, e.pointerType !== 'touch');
    this.beginStroke(pt);

    // Long-press eyedropper on touch devices
    if (e.pointerType === 'touch' && this.longPressEyedropper) {
      this.cancelLongPressTimer();
      this.longPressAnchor = { x: e.clientX, y: e.clientY, pt };
      this.longPressTimer = window.setTimeout(() => {
        this.longPressTimer = null;
        if (this.activeMode === 'stroke' && this.activeTouches.size === 1 && this.longPressAnchor) {
          this.abortCurrentStrokeForGesture();
          this.activeMode = 'eyedropper';
          const hex = this.sampleColorAt(this.longPressAnchor.pt);
          if (hex) this.callbacks.onGestureNotice?.(`ดูดสี ${hex}`);
        }
      }, LONG_PRESS_EYEDROPPER_MS);
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch' && this.activeTouches.has(e.pointerId)) {
      const entry = this.activeTouches.get(e.pointerId)!;
      entry.x = e.clientX;
      entry.y = e.clientY;
      if (Math.hypot(entry.x - entry.startX, entry.y - entry.startY) > 12) {
        this.multiTouchMoved = true;
      }
      if (this.longPressAnchor && Math.hypot(e.clientX - this.longPressAnchor.x, e.clientY - this.longPressAnchor.y) > 7) {
        this.cancelLongPressTimer();
      }

      if (this.isPinching && this.activeTouches.size >= 2) {
        const pts = Array.from(this.activeTouches.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        if (this.prevPinchDist > 4 && this.prevPinchMid && this.multiTouchMoved) {
          this.callbacks.onPinchZoom?.(
            dist / this.prevPinchDist,
            mid.x,
            mid.y,
            mid.x - this.prevPinchMid.x,
            mid.y - this.prevPinchMid.y
          );
        }
        this.prevPinchDist = dist;
        this.prevPinchMid = mid;
        e.preventDefault();
        return;
      }
    }

    this.emitCursor(e, e.pointerType !== 'touch');
    if (e.pointerId !== this.activePointerId) return;

    if (this.activeMode === 'resize_brush') {
      e.preventDefault();
      const dx = e.clientX - this.resizeStartX;
      const nextSize = Math.max(1, Math.min(200, Math.round(this.resizeStartSize + dx * 0.45)));
      this.style.size = nextSize;
      this.callbacks.onBrushSizeDrag?.(nextSize);
      this.emitCursor(e, true);
      return;
    }

    if (this.activeMode === 'pan' && this.panLastClient) {
      e.preventDefault();
      const dx = e.clientX - this.panLastClient.x;
      const dy = e.clientY - this.panLastClient.y;
      this.panLastClient = { x: e.clientX, y: e.clientY };
      this.callbacks.onPanDelta?.(dx, dy);
      return;
    }

    if (this.activeMode === 'eyedropper') {
      e.preventDefault();
      const pt = this.mapPointerToLogical(e);
      if (pt) this.sampleColorAt(pt);
      return;
    }

    if (this.activeMode === 'move' && this.moveStartPt) {
      e.preventDefault();
      const pt = this.mapPointerToLogical(e);
      const layer = this.getLayerById(this.activeStrokeLayerId);
      if (!pt || !layer) return;
      let dx = Math.round(pt.x - this.moveStartPt.x);
      let dy = Math.round(pt.y - this.moveStartPt.y);
      if (e.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      this.moveOffset = { dx, dy };
      layer.ctx.clearRect(0, 0, this.width, this.height);
      layer.ctx.drawImage(this.strokeBaseCanvas, dx, dy);
      this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
      return;
    }

    if (this.activeMode === 'shape' && this.shapeStartPt) {
      e.preventDefault();
      const pt = this.mapPointerToLogical(e);
      const layer = this.getLayerById(this.activeStrokeLayerId);
      if (!pt || !layer) return;

      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      const nextDirty = drawShapePreview(
        this.strokeCtx,
        this.shapeKind,
        this.shapeFilled,
        this.shapeStartPt.x,
        this.shapeStartPt.y,
        pt.x,
        pt.y,
        e.shiftKey,
        this.style.color,
        this.style.size
      );
      const union = mergeDirtyRects(this.shapePrevDirty, nextDirty);
      if (union) {
        this.applyStrokePatch(layer, union, {
          ...this.style,
          tool: 'brush',
          brush: 'round',
          alphaLock: layer.alphaLock,
        });
        this.scheduleRender(union);
      }
      this.shapePrevDirty = nextDirty;
      return;
    }

    if (this.activeMode !== 'stroke' || !this.isStroking) return;

    e.preventDefault();
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const source = events.length > 0 ? events : [e];
    const pts: StrokePoint[] = [];
    for (const ev of source) {
      const pt = this.mapPointerToLogical(ev);
      if (pt) {
        if (this.touchStrokeStartPt) {
          this.touchStrokeTravel = Math.max(
            this.touchStrokeTravel,
            Math.hypot(pt.x - this.touchStrokeStartPt.x, pt.y - this.touchStrokeStartPt.y)
          );
        }
        pts.push(pt);
      }
    }
    if (pts.length > 0) {
      this.moveStroke(pts);
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    this.cancelLongPressTimer();

    if (e.pointerType === 'touch') {
      this.activeTouches.delete(e.pointerId);
      if (this.activeTouches.size === 0) {
        const tapDur = Date.now() - this.multiTouchStartTime;
        if (!this.multiTouchMoved && tapDur < 280) {
          if (this.maxTouchCount === 2) {
            if (this.undo()) this.callbacks.onGestureNotice?.('↩ ย้อนกลับ');
          } else if (this.maxTouchCount === 3) {
            if (this.redo()) this.callbacks.onGestureNotice?.('↪ ทำซ้ำ');
          }
        }
        this.maxTouchCount = 0;
        this.isPinching = false;
        this.prevPinchMid = null;
        this.prevPinchDist = 0;
      } else if (this.isPinching && this.activeTouches.size < 2) {
        this.isPinching = false;
        this.prevPinchMid = null;
        this.prevPinchDist = 0;
      }
    }

    if (e.pointerId !== this.activePointerId) return;
    e.preventDefault();

    if (this.activeMode === 'move' && this.moveStartPt) {
      const layer = this.getLayerById(this.activeStrokeLayerId);
      if (layer && (this.moveOffset.dx !== 0 || this.moveOffset.dy !== 0)) {
        const before = this.strokeBaseCtx.getImageData(0, 0, this.width, this.height);
        const after = layer.ctx.getImageData(0, 0, this.width, this.height);
        this.nextSeq();
        this.pushHistory({
          kind: 'pixel_patch',
          layerId: layer.id,
          x: 0,
          y: 0,
          w: this.width,
          h: this.height,
          before,
          after,
        });
        this.updateThumbnail(layer);
        this.emitHistory();
        this.emitLayers();
        this.callbacks.onLayerReplacedSync?.({
          layerId: layer.id,
          strokeSeq: this.strokeSeq,
          canvas: layer.canvas,
        });
      }
      this.moveStartPt = null;
      this.moveOffset = { dx: 0, dy: 0 };
    } else if (this.activeMode === 'shape' && this.shapeStartPt) {
      const layer = this.getLayerById(this.activeStrokeLayerId);
      const intRect = clampIntRect(this.shapePrevDirty, this.width, this.height);
      if (layer && intRect) {
        const before = this.strokeBaseCtx.getImageData(intRect.x, intRect.y, intRect.w, intRect.h);
        const after = layer.ctx.getImageData(intRect.x, intRect.y, intRect.w, intRect.h);
        this.nextSeq();
        this.pushHistory({
          kind: 'pixel_patch',
          layerId: layer.id,
          x: intRect.x,
          y: intRect.y,
          w: intRect.w,
          h: intRect.h,
          before,
          after,
        });
        this.updateThumbnail(layer);
        this.emitHistory();
        this.emitLayers();
        this.callbacks.onColorUsed?.(this.style.color);
        this.callbacks.onLayerReplacedSync?.({
          layerId: layer.id,
          strokeSeq: this.strokeSeq,
          canvas: layer.canvas,
        });
      }
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      this.shapeStartPt = null;
      this.shapePrevDirty = null;
    } else if (this.activeMode === 'stroke') {
      const pt = this.mapPointerToLogical(e);
      this.endStroke(pt ?? undefined);
    }

    try {
      if (this.displayCanvas?.hasPointerCapture(e.pointerId)) {
        this.displayCanvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors.
    }
    this.activePointerId = null;
    this.activeMode = 'none';
    this.panLastClient = null;
  };

  private handlePointerHover = (e: PointerEvent): void => {
    this.emitCursor(e, e.pointerType !== 'touch');
  };

  private handlePointerLeave = (e: PointerEvent): void => {
    if (!this.isStroking) {
      this.emitCursor(e, false);
    }
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };
}
