export type Role = 'drawer1' | 'drawer2' | 'spectator';
export type RoomPhase = 'lobby' | 'countdown' | 'drawing';
export type DrawerSlot = 0 | 1;

export interface Participant {
  id: string;
  name: string;
  role: Role;
  ready: boolean;
  peeking: boolean;
  connected: boolean;
  is_host: boolean;
}

export interface RoomState {
  type: 'room_state';
  room_code: string;
  host_id: string;
  topic: string;
  phase: RoomPhase;
  countdown_ends_at: number;
  max_participants: number; // 0 = unlimited
  server_now: number;
  participants: Participant[];
}

export interface LayerMeta {
  id: number;
  name: string;
  visible: boolean;
  opacity: number; // 0..100
  alpha_lock?: boolean;
}

export interface CanvasMetaMsg {
  type: 'canvas_meta';
  slot: DrawerSlot;
  background_color: string;
  layers: LayerMeta[]; // bottom-to-top
}

export interface WelcomeMsg {
  type: 'welcome';
  client_id: string;
  session_token: string;
  room_code: string;
}

export interface TopicUpdatedMsg {
  type: 'topic_updated';
  topic: string;
  updated_by: string;
}

export interface PhaseChangedMsg {
  type: 'phase_changed';
  phase: RoomPhase;
  countdown_ends_at: number;
  server_now: number;
  reason?: string;
}

export interface ErrorMsg {
  type: 'error_msg';
  code: string;
  message: string;
}

export interface PongMsg {
  type: 'pong';
  t?: number;
  server_now: number;
}

export interface HelloMsg {
  type: 'hello';
  build_id: string;
  server_now: number;
}

export type ServerMessage =
  | WelcomeMsg
  | RoomState
  | TopicUpdatedMsg
  | PhaseChangedMsg
  | ErrorMsg
  | PongMsg
  | HelloMsg
  | CanvasMetaMsg;

export type ClientMessage =
  | { type: 'create_room'; name?: string }
  | { type: 'join_room'; room_code: string; name?: string; session_token?: string }
  | { type: 'leave_room' }
  | { type: 'select_role'; role: Role }
  | { type: 'set_ready'; ready: boolean }
  | { type: 'set_topic'; topic: string }
  | { type: 'set_peek'; peeking: boolean }
  | { type: 'set_max_participants'; max_participants: number }
  | { type: 'return_to_lobby' }
  | { type: 'ping'; t?: number }
  | { type: 'layer_add'; layer_id: number; insert_index: number; name: string }
  | { type: 'layer_delete'; layer_id: number }
  | { type: 'layer_reorder'; layer_ids: number[] }
  | {
      type: 'layer_update';
      layer_id: number;
      name?: string;
      visible?: boolean;
      opacity?: number;
      alpha_lock?: boolean;
    }
  | { type: 'layer_merge'; source_id: number; target_id: number }
  | { type: 'set_background'; color: string };

// Logical canvas & binary protocol constants (Protocol v1).
export const CANVAS_WIDTH = 960;
export const CANVAS_HEIGHT = 1200;
export const MAX_LAYERS = 50;

export const OP_STROKE_BEGIN = 0x01;
export const OP_STROKE_POINTS = 0x02;
export const OP_STROKE_END = 0x03;
export const OP_LAYER_SNAPSHOT = 0x10;
export const OP_LAYER_REPLACE = 0x11;

export const COORD_OFFSET = 512;
export const COORD_SCALE = 16;

export function encodeCoord(value: number): number {
  const encoded = Math.round((value + COORD_OFFSET) * COORD_SCALE);
  if (encoded < 0) return 0;
  if (encoded > 65535) return 65535;
  return encoded;
}

export function decodeCoord(encoded: number): number {
  return encoded / COORD_SCALE - COORD_OFFSET;
}

export function encodePressure(pressure: number): number {
  const scaled = Math.round(pressure * 255);
  if (scaled < 0) return 0;
  if (scaled > 255) return 255;
  return scaled;
}

export function decodePressure(encoded: number): number {
  return encoded / 255;
}

export type WireTool = 'brush' | 'eraser';
export type WireBrush = 'round' | 'soft' | 'pencil' | 'marker' | 'spray';
export type WireEraserMode = 'hard' | 'soft';

const BRUSH_TO_BYTE: Record<WireBrush, number> = {
  round: 0,
  soft: 1,
  pencil: 2,
  marker: 3,
  spray: 4,
};

const BYTE_TO_BRUSH: WireBrush[] = ['round', 'soft', 'pencil', 'marker', 'spray'];

const ERASER_TO_BYTE: Record<WireEraserMode, number> = {
  hard: 0,
  soft: 1,
};

const BYTE_TO_ERASER: WireEraserMode[] = ['hard', 'soft'];

export interface WireStrokeBegin {
  op: typeof OP_STROKE_BEGIN;
  slot: DrawerSlot;
  layerId: number;
  tool: WireTool;
  brush: WireBrush;
  eraserMode: WireEraserMode;
  color: string; // '#RRGGBB'
  opacity: number; // 0.01..1
  size: number; // 1..200
  seed: number; // uint32
  strokeSeq: number; // uint16
  alphaLock?: boolean; // packed into bit 7 of byte[3]
}

export interface WirePoint {
  x: number;
  y: number;
  pressure: number;
}

export interface WireStrokePoints {
  op: typeof OP_STROKE_POINTS;
  slot: DrawerSlot;
  points: WirePoint[];
}

export interface WireStrokeEnd {
  op: typeof OP_STROKE_END;
  slot: DrawerSlot;
}

export interface WireLayerImage {
  op: typeof OP_LAYER_SNAPSHOT | typeof OP_LAYER_REPLACE;
  slot: DrawerSlot;
  layerId: number;
  mime: 0 | 1; // 0 = webp, 1 = png
  strokeSeq: number; // uint16
  bytes: Uint8Array;
}

export type DecodedBinaryFrame =
  | WireStrokeBegin
  | WireStrokePoints
  | WireStrokeEnd
  | WireLayerImage;

function parseHexBytes(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [0, 0, 0];
}

function bytesToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function encodeStrokeBegin(frame: Omit<WireStrokeBegin, 'op'>): ArrayBuffer {
  const buf = new ArrayBuffer(17);
  const view = new DataView(buf);
  const [r, g, b] = parseHexBytes(frame.color);
  const isEraser = frame.tool === 'eraser';
  const modeByte = isEraser ? ERASER_TO_BYTE[frame.eraserMode] : BRUSH_TO_BYTE[frame.brush];
  const opacityByte = Math.max(1, Math.min(255, Math.round(frame.opacity * 255)));
  const size = Math.max(1, Math.min(200, Math.round(frame.size)));

  view.setUint8(0, OP_STROKE_BEGIN);
  view.setUint8(1, frame.slot);
  view.setUint8(2, frame.layerId & 0xff);
  view.setUint8(3, (isEraser ? 1 : 0) | (frame.alphaLock ? 0x80 : 0));
  view.setUint8(4, modeByte);
  view.setUint8(5, r);
  view.setUint8(6, g);
  view.setUint8(7, b);
  view.setUint8(8, opacityByte);
  view.setUint16(9, size, true);
  view.setUint32(11, frame.seed >>> 0, true);
  view.setUint16(15, frame.strokeSeq & 0xffff, true);
  return buf;
}

export function encodeStrokePoints(slot: DrawerSlot, points: WirePoint[]): ArrayBuffer {
  const count = Math.min(120, points.length);
  const buf = new ArrayBuffer(3 + count * 5);
  const view = new DataView(buf);
  view.setUint8(0, OP_STROKE_POINTS);
  view.setUint8(1, slot);
  view.setUint8(2, count);

  let offset = 3;
  for (let i = 0; i < count; i++) {
    const pt = points[i];
    view.setUint16(offset, encodeCoord(pt.x), true);
    view.setUint16(offset + 2, encodeCoord(pt.y), true);
    view.setUint8(offset + 4, encodePressure(pt.pressure));
    offset += 5;
  }
  return buf;
}

export function encodeStrokeEnd(slot: DrawerSlot): ArrayBuffer {
  const buf = new ArrayBuffer(2);
  const view = new DataView(buf);
  view.setUint8(0, OP_STROKE_END);
  view.setUint8(1, slot);
  return buf;
}

export function encodeLayerImageFrame(
  op: typeof OP_LAYER_SNAPSHOT | typeof OP_LAYER_REPLACE,
  slot: DrawerSlot,
  layerId: number,
  mime: 0 | 1,
  strokeSeq: number,
  imageBytes: Uint8Array
): ArrayBuffer {
  const buf = new ArrayBuffer(6 + imageBytes.byteLength);
  const view = new DataView(buf);
  view.setUint8(0, op);
  view.setUint8(1, slot);
  view.setUint8(2, layerId & 0xff);
  view.setUint8(3, mime);
  view.setUint16(4, strokeSeq & 0xffff, true);
  new Uint8Array(buf, 6).set(imageBytes);
  return buf;
}

export function decodeBinaryFrame(buf: ArrayBuffer): DecodedBinaryFrame | null {
  if (buf.byteLength < 2) return null;
  const view = new DataView(buf);
  const op = view.getUint8(0);
  const slotRaw = view.getUint8(1);
  if (slotRaw !== 0 && slotRaw !== 1) return null;
  const slot: DrawerSlot = slotRaw;

  switch (op) {
    case OP_STROKE_BEGIN: {
      if (buf.byteLength !== 17) return null;
      const layerId = view.getUint8(2);
      const b3 = view.getUint8(3);
      const tool: WireTool = (b3 & 0x01) === 1 ? 'eraser' : 'brush';
      const alphaLock = (b3 & 0x80) !== 0;
      const modeByte = view.getUint8(4);
      const r = view.getUint8(5);
      const g = view.getUint8(6);
      const b = view.getUint8(7);
      const opacity = Math.max(0.01, Math.min(1, view.getUint8(8) / 255));
      const size = Math.max(1, Math.min(200, view.getUint16(9, true)));
      const seed = view.getUint32(11, true) >>> 0;
      const strokeSeq = view.getUint16(15, true);
      return {
        op: OP_STROKE_BEGIN,
        slot,
        layerId,
        tool,
        brush: tool === 'brush' ? (BYTE_TO_BRUSH[modeByte] ?? 'round') : 'round',
        eraserMode: tool === 'eraser' ? (BYTE_TO_ERASER[modeByte] ?? 'hard') : 'hard',
        color: bytesToHex(r, g, b),
        opacity,
        size,
        seed,
        strokeSeq,
        alphaLock,
      };
    }

    case OP_STROKE_POINTS: {
      if (buf.byteLength < 8) return null;
      const count = view.getUint8(2);
      if (count === 0 || 3 + count * 5 !== buf.byteLength) return null;
      const points: WirePoint[] = [];
      let offset = 3;
      for (let i = 0; i < count; i++) {
        points.push({
          x: decodeCoord(view.getUint16(offset, true)),
          y: decodeCoord(view.getUint16(offset + 2, true)),
          pressure: decodePressure(view.getUint8(offset + 4)),
        });
        offset += 5;
      }
      return { op: OP_STROKE_POINTS, slot, points };
    }

    case OP_STROKE_END: {
      if (buf.byteLength !== 2) return null;
      return { op: OP_STROKE_END, slot };
    }

    case OP_LAYER_SNAPSHOT:
    case OP_LAYER_REPLACE: {
      if (buf.byteLength < 6) return null;
      const layerId = view.getUint8(2);
      const mimeRaw = view.getUint8(3);
      if (mimeRaw !== 0 && mimeRaw !== 1) return null;
      const strokeSeq = view.getUint16(4, true);
      const bytes = new Uint8Array(buf.slice(6));
      return {
        op,
        slot,
        layerId,
        mime: mimeRaw,
        strokeSeq,
        bytes,
      };
    }

    default:
      return null;
  }
}
