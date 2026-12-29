import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  OP_LAYER_REPLACE,
  OP_LAYER_SNAPSHOT,
  OP_STROKE_BEGIN,
  OP_STROKE_END,
  OP_STROKE_POINTS,
  type CanvasMetaMsg,
  type DecodedBinaryFrame,
  type DrawerSlot,
} from '../net/protocol.ts';
import {
  drawQuadraticSegment,
  expandDirtyRect,
  getDabPad,
  getEffectiveCompositeOpacity,
  mergeDirtyRects,
  mulberry32,
  stampDab,
  type DirtyRect,
  type StrokePoint,
  type StrokeStyle,
} from './brushes.ts';
import { decodeImageBytes, releaseDecodedImage } from './snapshot.ts';

interface RemoteLayer {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..1
  alphaLock: boolean;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function getCtx(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return ctx;
}

/**
 * Pure-TS renderer for a remote drawer slot (used by Spectator 50/50 view and Peek PiP).
 * Serializes async snapshot decoding and live stroke playback in strict arrival order.
 */
export class RemoteCanvasRenderer {
  public readonly slot: DrawerSlot;
  public readonly width = CANVAS_WIDTH;
  public readonly height = CANVAS_HEIGHT;

  private backgroundColor = '#FFFFFF';
  private layers: RemoteLayer[] = [];

  private strokeBaseCanvas: HTMLCanvasElement;
  private strokeBaseCtx: CanvasRenderingContext2D;
  private strokeCanvas: HTMLCanvasElement;
  private strokeCtx: CanvasRenderingContext2D;

  private displayCanvas: HTMLCanvasElement | null = null;
  private displayCtx: CanvasRenderingContext2D | null = null;

  private activeLayerId = 1;
  private activeStyle: StrokeStyle | null = null;
  private prng: () => number = mulberry32(1);
  private lastPt: StrokePoint | null = null;
  private lastMid: StrokePoint | null = null;
  private carry = { carry: 0 };

  private queue: Promise<void> = Promise.resolve();
  private drawingWatchdog: number | null = null;
  private activityCallback: ((drawing: boolean) => void) | null = null;
  private visibilityListenerAttached = false;

  constructor(slot: DrawerSlot) {
    this.slot = slot;
    this.strokeBaseCanvas = createCanvas(this.width, this.height);
    this.strokeBaseCtx = getCtx(this.strokeBaseCanvas);
    this.strokeCanvas = createCanvas(this.width, this.height);
    this.strokeCtx = getCtx(this.strokeCanvas);
    this.reset();
  }

  public setOnDrawingActivity(cb: ((drawing: boolean) => void) | null): void {
    this.activityCallback = cb;
  }

  public attach(canvas: HTMLCanvasElement | null): void {
    if (this.displayCanvas === canvas) return;
    this.displayCanvas = canvas;
    if (!canvas) {
      this.displayCtx = null;
      if (this.visibilityListenerAttached) {
        document.removeEventListener('visibilitychange', this.handleVisibilityChange);
        this.visibilityListenerAttached = false;
      }
      return;
    }
    canvas.width = this.width;
    canvas.height = this.height;
    this.displayCtx = getCtx(canvas);
    if (!this.visibilityListenerAttached) {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      this.visibilityListenerAttached = true;
    }
    this.renderRectNow(0, 0, this.width, this.height);
  }

  public reset(): void {
    this.backgroundColor = '#FFFFFF';
    this.layers = [this.createLayer(1, 'เลเยอร์ 1', true, 100, false)];
    this.activeLayerId = 1;
    this.activeStyle = null;
    this.lastPt = null;
    this.lastMid = null;
    this.carry = { carry: 0 };
    this.clearActivity();
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
  }

  public enqueueMeta(meta: CanvasMetaMsg): void {
    this.queue = this.queue.then(() => {
      this.applyMeta(meta);
    }).catch(() => {});
  }

  public enqueueBinary(frame: DecodedBinaryFrame): void {
    this.queue = this.queue.then(async () => {
      await this.applyFrame(frame);
    }).catch(() => {});
  }

  public drawCompositeTo(
    ctx: CanvasRenderingContext2D,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ): void {
    ctx.save();
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(dx, dy, dw, dh);
    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, 0, 0, this.width, this.height, dx, dy, dw, dh);
    }
    ctx.restore();
  }

  public static async exportSideBySidePNG(
    left: RemoteCanvasRenderer,
    right: RemoteCanvasRenderer,
    topic: string,
    leftName: string,
    rightName: string
  ): Promise<Blob | null> {
    const pad = 40;
    const gap = 32;
    const headerH = 110;
    const labelH = 44;
    const totalW = pad * 2 + CANVAS_WIDTH * 2 + gap;
    const totalH = headerH + CANVAS_HEIGHT + labelH + pad;

    const out = createCanvas(totalW, totalH);
    const ctx = getCtx(out);

    ctx.fillStyle = '#2d2b29';
    ctx.fillRect(0, 0, totalW, totalH);

    // Header
    ctx.fillStyle = '#faf7f2';
    ctx.font = 'bold 42px "Noto Sans Thai", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(topic ? `หัวข้อ: ${topic}` : 'วาดรูปชิล ๆ', totalW / 2, headerH / 2);

    // Left & Right artwork
    const leftX = pad;
    const rightX = pad + CANVAS_WIDTH + gap;
    const artY = headerH;

    left.drawCompositeTo(ctx, leftX, artY, CANVAS_WIDTH, CANVAS_HEIGHT);
    right.drawCompositeTo(ctx, rightX, artY, CANVAS_WIDTH, CANVAS_HEIGHT);

    // Drawer names
    ctx.fillStyle = '#f5f0e8';
    ctx.font = 'bold 30px "Noto Sans Thai", "Segoe UI", sans-serif';
    ctx.fillText(leftName || 'ผู้วาด 1', leftX + CANVAS_WIDTH / 2, artY + CANVAS_HEIGHT + labelH / 2 + 6);
    ctx.fillText(rightName || 'ผู้วาด 2', rightX + CANVAS_WIDTH / 2, artY + CANVAS_HEIGHT + labelH / 2 + 6);

    return new Promise((resolve) => out.toBlob((blob) => resolve(blob), 'image/png'));
  }

  // ---- Internal ----

  private createLayer(
    id: number,
    name: string,
    visible: boolean,
    opacityPct: number,
    alphaLock = false
  ): RemoteLayer {
    const canvas = createCanvas(this.width, this.height);
    return {
      id,
      name,
      visible,
      opacity: Math.max(0, Math.min(100, opacityPct)) / 100,
      alphaLock,
      canvas,
      ctx: getCtx(canvas),
    };
  }

  private getOrCreateLayer(id: number): RemoteLayer {
    let l = this.layers.find((x) => x.id === id);
    if (!l) {
      l = this.createLayer(id, `เลเยอร์ ${id}`, true, 100, false);
      this.layers.push(l);
    }
    return l;
  }

  private applyMeta(meta: CanvasMetaMsg): void {
    const existing = new Map(this.layers.map((l) => [l.id, l]));
    const next: RemoteLayer[] = [];
    for (const m of meta.layers) {
      const prev = existing.get(m.id);
      if (prev) {
        prev.name = m.name;
        prev.visible = m.visible;
        prev.opacity = Math.max(0, Math.min(100, m.opacity)) / 100;
        prev.alphaLock = Boolean(m.alpha_lock);
        next.push(prev);
      } else {
        next.push(this.createLayer(m.id, m.name, m.visible, m.opacity, Boolean(m.alpha_lock)));
      }
    }
    if (next.length === 0) {
      next.push(this.createLayer(1, 'เลเยอร์ 1', true, 100, false));
    }
    this.layers = next;
    this.backgroundColor = meta.background_color.toUpperCase();
    this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
  }

  private async applyFrame(frame: DecodedBinaryFrame): Promise<void> {
    if (frame.op === OP_LAYER_SNAPSHOT || frame.op === OP_LAYER_REPLACE) {
      const layer = this.getOrCreateLayer(frame.layerId);
      const decoded = await decodeImageBytes(frame.mime, frame.bytes);
      try {
        layer.ctx.clearRect(0, 0, this.width, this.height);
        layer.ctx.drawImage(decoded, 0, 0, this.width, this.height);
      } finally {
        releaseDecodedImage(decoded);
      }
      this.scheduleRender({ minX: 0, minY: 0, maxX: this.width, maxY: this.height });
      return;
    }

    if (frame.op === OP_STROKE_BEGIN) {
      const layer = this.getOrCreateLayer(frame.layerId);
      this.activeLayerId = layer.id;
      this.activeStyle = {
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
      this.prng = mulberry32(frame.seed);
      this.lastPt = null;
      this.lastMid = null;
      this.carry = { carry: 0 };

      this.strokeBaseCtx.clearRect(0, 0, this.width, this.height);
      this.strokeBaseCtx.drawImage(layer.canvas, 0, 0);
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      this.pulseActivity();
      return;
    }

    if (frame.op === OP_STROKE_POINTS && this.activeStyle) {
      const layer = this.getOrCreateLayer(this.activeLayerId);
      let batch: DirtyRect | null = null;
      for (const pt of frame.points) {
        if (!this.lastPt || !this.lastMid) {
          this.lastPt = { ...pt };
          this.lastMid = { ...pt };
          stampDab(this.strokeCtx, pt.x, pt.y, pt.pressure, this.activeStyle, this.prng);
          batch = mergeDirtyRects(batch, expandDirtyRect(null, pt.x, pt.y, getDabPad(this.activeStyle)));
          continue;
        }
        const mid: StrokePoint = {
          x: (this.lastPt.x + pt.x) / 2,
          y: (this.lastPt.y + pt.y) / 2,
          pressure: (this.lastPt.pressure + pt.pressure) / 2,
        };
        const seg = drawQuadraticSegment(
          this.strokeCtx,
          this.lastMid,
          this.lastPt,
          mid,
          this.activeStyle,
          this.prng,
          this.carry
        );
        if (seg) batch = mergeDirtyRects(batch, seg);
        this.lastPt = pt;
        this.lastMid = mid;
      }
      if (batch) {
        this.applyPatch(layer, batch, this.activeStyle);
        this.scheduleRender(batch);
      }
      this.pulseActivity();
      return;
    }

    if (frame.op === OP_STROKE_END && this.activeStyle) {
      const layer = this.getOrCreateLayer(this.activeLayerId);
      if (this.lastPt && this.lastMid) {
        const seg = drawQuadraticSegment(
          this.strokeCtx,
          this.lastMid,
          this.lastPt,
          this.lastPt,
          this.activeStyle,
          this.prng,
          this.carry
        );
        if (seg) {
          this.applyPatch(layer, seg, this.activeStyle);
          this.scheduleRender(seg);
        }
      }
      this.activeStyle = null;
      this.lastPt = null;
      this.lastMid = null;
      this.strokeCtx.clearRect(0, 0, this.width, this.height);
      this.clearActivity();
    }
  }

  private applyPatch(layer: RemoteLayer, dirty: DirtyRect, style: StrokeStyle): void {
    const x0 = Math.max(0, Math.floor(dirty.minX));
    const y0 = Math.max(0, Math.floor(dirty.minY));
    const x1 = Math.min(this.width, Math.ceil(dirty.maxX));
    const y1 = Math.min(this.height, Math.ceil(dirty.maxY));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return;

    const ctx = layer.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, w, h);
    ctx.clip();
    ctx.clearRect(x0, y0, w, h);

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(this.strokeBaseCanvas, x0, y0, w, h, x0, y0, w, h);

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
    ctx.drawImage(this.strokeCanvas, x0, y0, w, h, x0, y0, w, h);
    ctx.restore();
  }

  private scheduleRender(dirty: DirtyRect): void {
    if (!this.displayCtx) return;
    const x0 = Math.max(0, Math.floor(dirty.minX));
    const y0 = Math.max(0, Math.floor(dirty.minY));
    const x1 = Math.min(this.width, Math.ceil(dirty.maxX));
    const y1 = Math.min(this.height, Math.ceil(dirty.maxY));
    if (x1 > x0 && y1 > y0) {
      // Composite immediately so background/occluded Spectator tabs stay live even when rAF is paused.
      this.renderRectNow(x0, y0, x1 - x0, y1 - y0);
    }
  }

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible' && this.displayCtx) {
      this.renderRectNow(0, 0, this.width, this.height);
    }
  };

  private renderRectNow(x: number, y: number, w: number, h: number): void {
    const ctx = this.displayCtx;
    if (!ctx) return;
    ctx.save();
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(x, y, w, h);
    for (const layer of this.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;
      ctx.globalAlpha = layer.opacity;
      ctx.drawImage(layer.canvas, x, y, w, h, x, y, w, h);
    }
    ctx.restore();
  }

  private pulseActivity(): void {
    this.activityCallback?.(true);
    if (this.drawingWatchdog !== null) {
      window.clearTimeout(this.drawingWatchdog);
    }
    this.drawingWatchdog = window.setTimeout(() => {
      this.drawingWatchdog = null;
      this.activityCallback?.(false);
    }, 1500);
  }

  private clearActivity(): void {
    if (this.drawingWatchdog !== null) {
      window.clearTimeout(this.drawingWatchdog);
      this.drawingWatchdog = null;
    }
    this.activityCallback?.(false);
  }
}
