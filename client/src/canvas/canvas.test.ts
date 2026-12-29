import assert from 'node:assert/strict';
import test from 'node:test';
import { hexToRgb, hsvToRgb, rgbToHex, rgbToHsv } from './color.ts';
import { mulberry32 } from './brushes.ts';
import { scanlineFloodFill } from './fill.ts';
import { DEFAULT_VIEWPORT, resolveToolShortcut, zoomAroundOffset } from './tools.ts';
import {
  decodeBinaryFrame,
  decodeCoord,
  decodePressure,
  encodeCoord,
  encodeLayerImageFrame,
  encodePressure,
  encodeStrokeBegin,
  encodeStrokeEnd,
  encodeStrokePoints,
  OP_LAYER_REPLACE,
  OP_LAYER_SNAPSHOT,
  OP_STROKE_BEGIN,
  OP_STROKE_END,
  OP_STROKE_POINTS,
} from '../net/protocol.ts';

test('hexToRgb and rgbToHex conversions', () => {
  assert.deepEqual(hexToRgb('#fff'), { r: 255, g: 255, b: 255 });
  assert.deepEqual(hexToRgb('1a2b3c'), { r: 0x1a, g: 0x2b, b: 0x3c });
  assert.deepEqual(hexToRgb('#DC2626'), { r: 220, g: 38, b: 38 });
  assert.equal(hexToRgb('#12'), null);
  assert.equal(hexToRgb('#ZZZZZZ'), null);

  assert.equal(rgbToHex({ r: 28, g: 25, b: 23 }), '#1C1917');
  assert.equal(rgbToHex({ r: -5, g: 260, b: 15.6 }), '#00FF10');
});

test('rgbToHsv <-> hsvToRgb round-trip accuracy', () => {
  const samples = [
    { r: 0, g: 0, b: 0 },
    { r: 255, g: 255, b: 255 },
    { r: 128, g: 128, b: 128 },
    { r: 255, g: 0, b: 0 },
    { r: 0, g: 255, b: 0 },
    { r: 0, g: 0, b: 255 },
    { r: 234, g: 88, b: 12 },
    { r: 13, g: 148, b: 136 },
    { r: 147, g: 51, b: 234 },
  ];

  for (const s of samples) {
    const back = hsvToRgb(rgbToHsv(s));
    assert.ok(Math.abs(back.r - s.r) <= 1, `r mismatch for ${JSON.stringify(s)} -> ${JSON.stringify(back)}`);
    assert.ok(Math.abs(back.g - s.g) <= 1, `g mismatch for ${JSON.stringify(s)} -> ${JSON.stringify(back)}`);
    assert.ok(Math.abs(back.b - s.b) <= 1, `b mismatch for ${JSON.stringify(s)} -> ${JSON.stringify(back)}`);
  }
});

test('mulberry32 deterministic PRNG sequence', () => {
  const a1 = mulberry32(123456);
  const a2 = mulberry32(123456);
  const b1 = mulberry32(654321);

  const seqA1 = Array.from({ length: 8 }, () => a1());
  const seqA2 = Array.from({ length: 8 }, () => a2());
  const seqB1 = Array.from({ length: 8 }, () => b1());

  assert.deepEqual(seqA1, seqA2);
  assert.notDeepEqual(seqA1, seqB1);
  for (const v of seqA1) {
    assert.ok(v >= 0 && v < 1, `PRNG out of [0,1): ${v}`);
  }
});

test('binary coordinate & pressure encoding supports negative padding', () => {
  const coords = [-250, -0.5, 0, 480.25, 960, 1200, 1350.75];
  for (const c of coords) {
    const encoded = encodeCoord(c);
    assert.ok(Number.isInteger(encoded) && encoded >= 0 && encoded <= 65535);
    const decoded = decodeCoord(encoded);
    assert.ok(Math.abs(decoded - c) <= 0.0625, `coord drift for ${c}: got ${decoded}`);
  }

  for (const p of [0, 0.25, 0.5, 0.74, 1]) {
    const encoded = encodePressure(p);
    assert.ok(Number.isInteger(encoded) && encoded >= 0 && encoded <= 255);
    const decoded = decodePressure(encoded);
    assert.ok(Math.abs(decoded - p) <= 1 / 255 + 1e-6);
  }
});

test('binary stroke & layer frame codecs match Protocol v1 byte layout', () => {
  const beginBuf = encodeStrokeBegin({
    slot: 1,
    layerId: 4,
    tool: 'brush',
    brush: 'spray',
    eraserMode: 'hard',
    color: '#DC2626',
    opacity: 0.6,
    size: 42,
    seed: 0xdeadbeef,
    strokeSeq: 513,
  });
  assert.equal(beginBuf.byteLength, 17);
  const begin = decodeBinaryFrame(beginBuf);
  assert.ok(begin && begin.op === OP_STROKE_BEGIN);
  assert.equal(begin.slot, 1);
  assert.equal(begin.layerId, 4);
  assert.equal(begin.tool, 'brush');
  assert.equal(begin.brush, 'spray');
  assert.equal(begin.color, '#DC2626');
  assert.equal(begin.size, 42);
  assert.equal(begin.seed, 0xdeadbeef);
  assert.equal(begin.strokeSeq, 513);

  const ptsBuf = encodeStrokePoints(0, [
    { x: -120.5, y: 0, pressure: 0.5 },
    { x: 960, y: 1200, pressure: 1 },
  ]);
  assert.equal(ptsBuf.byteLength, 3 + 2 * 5);
  const pts = decodeBinaryFrame(ptsBuf);
  assert.ok(pts && pts.op === OP_STROKE_POINTS);
  assert.equal(pts.points.length, 2);
  assert.ok(Math.abs(pts.points[0].x - -120.5) <= 0.0625);
  assert.ok(Math.abs(pts.points[1].y - 1200) <= 0.0625);

  const endBuf = encodeStrokeEnd(1);
  assert.equal(endBuf.byteLength, 2);
  const end = decodeBinaryFrame(endBuf);
  assert.ok(end && end.op === OP_STROKE_END && end.slot === 1);

  const imgBytes = new Uint8Array([10, 20, 30, 40]);
  const snapBuf = encodeLayerImageFrame(OP_LAYER_SNAPSHOT, 0, 2, 0, 99, imgBytes);
  assert.equal(snapBuf.byteLength, 6 + 4);
  const snap = decodeBinaryFrame(snapBuf);
  assert.ok(snap && snap.op === OP_LAYER_SNAPSHOT);
  assert.equal(snap.mime, 0);
  assert.equal(snap.strokeSeq, 99);
  assert.deepEqual(Array.from(snap.bytes), [10, 20, 30, 40]);

  const repBuf = encodeLayerImageFrame(OP_LAYER_REPLACE, 1, 3, 1, 100, imgBytes);
  const rep = decodeBinaryFrame(repBuf);
  assert.ok(rep && rep.op === OP_LAYER_REPLACE && rep.mime === 1 && rep.layerId === 3);
});

test('scanlineFloodFill fills enclosed region without leaking or looping', () => {
  const w = 10;
  const h = 10;
  const buf = new Uint8ClampedArray(w * h * 4);
  // Draw an opaque black 1px border square at (2,2)..(7,7)
  const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    const i = (y * w + x) * 4;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  };
  for (let i = 2; i <= 7; i++) {
    setPx(i, 2, 0, 0, 0, 255);
    setPx(i, 7, 0, 0, 0, 255);
    setPx(2, i, 0, 0, 0, 255);
    setPx(7, i, 0, 0, 0, 255);
  }

  // Fill inside box at (4,4) with solid red
  const res = scanlineFloodFill({
    width: w,
    height: h,
    startX: 4,
    startY: 4,
    referenceData: buf,
    targetData: buf,
    fillRgba: [255, 0, 0, 255],
    tolerance: 32,
  });
  assert.equal(res.changed, true);
  const out = new Uint8ClampedArray(res.resultBuffer);
  // Inside pixel is red
  const inIdx = (4 * w + 4) * 4;
  assert.deepEqual([out[inIdx], out[inIdx + 1], out[inIdx + 2], out[inIdx + 3]], [255, 0, 0, 255]);
  // Border remains black
  const borderIdx = (2 * w + 4) * 4;
  assert.deepEqual([out[borderIdx], out[borderIdx + 1], out[borderIdx + 2], out[borderIdx + 3]], [0, 0, 0, 255]);
  // Outside pixel remains transparent
  const outIdx = (0 * w + 0) * 4;
  assert.equal(out[outIdx + 3], 0);

  // Filling transparent with transparent terminates safely
  const noop = scanlineFloodFill({
    width: w,
    height: h,
    startX: 0,
    startY: 0,
    referenceData: buf,
    targetData: buf,
    fillRgba: [0, 0, 0, 0],
    tolerance: 32,
  });
  assert.equal(noop.changed, true);

  // Out-of-bounds seed returns changed=false
  const oob = scanlineFloodFill({
    width: w,
    height: h,
    startX: -1,
    startY: 5,
    referenceData: buf,
    targetData: buf,
    fillRgba: [255, 0, 0, 255],
    tolerance: 32,
  });
  assert.equal(oob.changed, false);
});

test('zoomAroundOffset clamps zoom and keeps cursor offset steady; shortcut resolver handles e.code', () => {
  const z1 = zoomAroundOffset(DEFAULT_VIEWPORT, 2, 100, -50);
  assert.equal(z1.zoom, 2);
  assert.equal(z1.panX, -100);
  assert.equal(z1.panY, 50);

  const zMax = zoomAroundOffset(DEFAULT_VIEWPORT, 99, 0, 0);
  assert.equal(zMax.zoom, 5);
  const zMin = zoomAroundOffset(DEFAULT_VIEWPORT, 0.01, 0, 0);
  assert.equal(zMin.zoom, 0.35);

  assert.deepEqual(resolveToolShortcut({ code: 'KeyG' }), { type: 'tool', tool: 'fill' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyI' }), { type: 'tool', tool: 'eyedropper' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyU' }), { type: 'tool', tool: 'shape' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyV' }), { type: 'tool', tool: 'move' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyH' }), { type: 'tool', tool: 'pan' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyM' }), { type: 'flip_horizontal' });
  assert.deepEqual(resolveToolShortcut({ code: 'Tab' }), { type: 'toggle_zen' });
  assert.deepEqual(resolveToolShortcut({ code: 'Digit0' }), { type: 'zoom_reset' });
  assert.deepEqual(resolveToolShortcut({ code: 'KeyZ', ctrlKey: true, shiftKey: true }), { type: 'redo' });
});

test('STROKE_BEGIN packs alphaLock flag without changing 17-byte size', () => {
  const lockedBuf = encodeStrokeBegin({
    slot: 0,
    layerId: 2,
    tool: 'brush',
    brush: 'round',
    eraserMode: 'hard',
    color: '#0D9488',
    opacity: 1,
    size: 16,
    seed: 42,
    strokeSeq: 7,
    alphaLock: true,
  });
  assert.equal(lockedBuf.byteLength, 17);
  const locked = decodeBinaryFrame(lockedBuf);
  assert.ok(locked && locked.op === OP_STROKE_BEGIN);
  assert.equal(locked.tool, 'brush');
  assert.equal(locked.alphaLock, true);

  const unlockedBuf = encodeStrokeBegin({
    slot: 1,
    layerId: 1,
    tool: 'eraser',
    brush: 'round',
    eraserMode: 'soft',
    color: '#000000',
    opacity: 0.5,
    size: 12,
    seed: 9,
    strokeSeq: 8,
    alphaLock: false,
  });
  assert.equal(unlockedBuf.byteLength, 17);
  const unlocked = decodeBinaryFrame(unlockedBuf);
  assert.ok(unlocked && unlocked.op === OP_STROKE_BEGIN);
  assert.equal(unlocked.tool, 'eraser');
  assert.equal(unlocked.alphaLock, false);
});

test('scanlineFloodFill with preserveAlpha protects transparent pixels', () => {
  const w = 6;
  const h = 6;
  const buf = new Uint8ClampedArray(w * h * 4);
  // Paint a 2x2 opaque blue block at (2,2)..(3,3)
  const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
    const i = (y * w + x) * 4;
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  };
  setPx(2, 2, 0, 0, 255, 180);
  setPx(3, 2, 0, 0, 255, 255);
  setPx(2, 3, 0, 0, 255, 255);
  setPx(3, 3, 0, 0, 255, 255);

  // Starting on transparent pixel does nothing
  const skip = scanlineFloodFill({
    width: w,
    height: h,
    startX: 0,
    startY: 0,
    referenceData: buf,
    targetData: buf,
    fillRgba: [255, 0, 0, 255],
    tolerance: 32,
    preserveAlpha: true,
  });
  assert.equal(skip.changed, false);

  // Starting on semi-transparent blue pixel recolors RGB while keeping exact alpha=180 and leaving (0,0) alpha=0
  const hit = scanlineFloodFill({
    width: w,
    height: h,
    startX: 2,
    startY: 2,
    referenceData: buf,
    targetData: buf,
    fillRgba: [255, 0, 0, 255],
    tolerance: 40,
    preserveAlpha: true,
  });
  assert.equal(hit.changed, true);
  const out = new Uint8ClampedArray(hit.resultBuffer);
  const i00 = 0;
  const i22 = (2 * w + 2) * 4;
  assert.equal(out[i00 + 3], 0);
  assert.deepEqual([out[i22], out[i22 + 1], out[i22 + 2], out[i22 + 3]], [255, 0, 0, 180]);
});
