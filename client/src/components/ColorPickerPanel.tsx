import { useEffect, useRef, useState } from 'react';
import {
  clampByte,
  hexToRgb,
  hsvToRgb,
  rgbToHex,
  rgbToHsv,
  type HSV,
  type RGB,
} from '../canvas/color';
import { copyToClipboard } from '../utils/clipboard';

interface ColorPickerPanelProps {
  primaryColor: string;
  secondaryColor: string;
  recentColors: string[];
  onChangePrimary: (hex: string) => void;
  onSwapColors: () => void;
}

const STARTER_SWATCHES: string[] = [
  '#1C1917',
  '#57534E',
  '#A8A29E',
  '#FFFFFF',
  '#DC2626',
  '#EA580C',
  '#F59E0B',
  '#EAB308',
  '#16A34A',
  '#0D9488',
  '#2563EB',
  '#9333EA',
];

export function ColorPickerPanel({
  primaryColor,
  secondaryColor,
  recentColors,
  onChangePrimary,
  onSwapColors,
}: ColorPickerPanelProps) {
  const initialRgb = hexToRgb(primaryColor) ?? { r: 28, g: 25, b: 23 };
  const [hsv, setHsv] = useState<HSV>(() => rgbToHsv(initialRgb));
  const [hexDraft, setHexDraft] = useState(primaryColor.toUpperCase());
  const [copied, setCopied] = useState(false);

  const svSquareRef = useRef<HTMLDivElement | null>(null);
  const hueBarRef = useRef<HTMLDivElement | null>(null);
  const draggingSvRef = useRef(false);
  const draggingHueRef = useRef(false);

  // Sync external color changes while preserving hue when dragging across white/gray/black.
  useEffect(() => {
    const normalized = primaryColor.toUpperCase();
    setHexDraft(normalized);
    const curHex = rgbToHex(hsvToRgb(hsv));
    if (curHex !== normalized) {
      const parsed = hexToRgb(normalized);
      if (parsed) {
        const next = rgbToHsv(parsed);
        setHsv((prev) => ({
          h: next.s === 0 || next.v === 0 ? prev.h : next.h,
          s: next.s,
          v: next.v,
        }));
      }
    }
  }, [primaryColor]);

  const rgb: RGB = hsvToRgb(hsv);

  const applyHsv = (next: HSV) => {
    const clamped: HSV = {
      h: Math.max(0, Math.min(360, next.h)),
      s: Math.max(0, Math.min(1, next.s)),
      v: Math.max(0, Math.min(1, next.v)),
    };
    setHsv(clamped);
    const hex = rgbToHex(hsvToRgb(clamped));
    setHexDraft(hex);
    onChangePrimary(hex);
  };

  const applyRgb = (next: RGB) => {
    const clamped: RGB = {
      r: clampByte(next.r),
      g: clampByte(next.g),
      b: clampByte(next.b),
    };
    const nextHsv = rgbToHsv(clamped);
    setHsv((prev) => ({
      h: nextHsv.s === 0 || nextHsv.v === 0 ? prev.h : nextHsv.h,
      s: nextHsv.s,
      v: nextHsv.v,
    }));
    const hex = rgbToHex(clamped);
    setHexDraft(hex);
    onChangePrimary(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svSquareRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    applyHsv({ ...hsv, s, v });
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueBarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    applyHsv({ ...hsv, h: ratio * 360 });
  };

  const handleHexChange = (val: string) => {
    setHexDraft(val.toUpperCase());
    const parsed = hexToRgb(val);
    if (parsed) {
      const normalized = rgbToHex(parsed);
      const nextHsv = rgbToHsv(parsed);
      setHsv((prev) => ({
        h: nextHsv.s === 0 || nextHsv.v === 0 ? prev.h : nextHsv.h,
        s: nextHsv.s,
        v: nextHsv.v,
      }));
      onChangePrimary(normalized);
    }
  };

  const handleCopyHex = async () => {
    if (await copyToClipboard(primaryColor.toUpperCase())) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }
  };

  const hueColor = rgbToHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));

  return (
    <section className="rounded-xl border border-stone-600/80 bg-[#2f2d2a] p-3 text-stone-100">
      <div className="flex items-center justify-between mb-2.5">
        <h3 className="text-xs font-bold tracking-wide text-stone-200">ถาดสี (RGB / HEX)</h3>
        <div className="flex items-center gap-1.5">
          {/* Secondary / Primary swatches */}
          <button
            type="button"
            onClick={onSwapColors}
            title="สลับสีหลัก/รอง (X)"
            className="relative h-7 w-10 cursor-pointer group"
          >
            <span
              className="absolute bottom-0 right-0 h-5 w-5 rounded border border-stone-300/80 shadow-xs"
              style={{ backgroundColor: secondaryColor }}
            />
            <span
              className="absolute top-0 left-0 h-5 w-5 rounded border-2 border-white shadow-sm"
              style={{ backgroundColor: primaryColor }}
            />
          </button>
          <button
            type="button"
            onClick={onSwapColors}
            title="สลับสี (X)"
            className="rounded border border-stone-500 bg-stone-700/70 px-1.5 py-0.5 text-[10px] font-semibold text-stone-200 hover:bg-stone-600 transition cursor-pointer"
          >
            ⇄
          </button>
        </div>
      </div>

      {/* 2D Saturation / Value Square */}
      <div
        ref={svSquareRef}
        onPointerDown={(e) => {
          draggingSvRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingSvRef.current) return;
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingSvRef.current = false;
        }}
        onPointerCancel={() => {
          draggingSvRef.current = false;
        }}
        className="touch-canvas relative w-full h-36 rounded-lg overflow-hidden cursor-crosshair border border-stone-600"
        style={{ backgroundColor: hueColor }}
      >
        <div
          className="absolute inset-0"
          style={{ background: 'linear-gradient(to right, #FFFFFF, rgba(255,255,255,0))' }}
        />
        <div
          className="absolute inset-0"
          style={{ background: 'linear-gradient(to top, #000000, rgba(0,0,0,0))' }}
        />
        <div
          className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.65)]"
          style={{
            left: `${hsv.s * 100}%`,
            top: `${(1 - hsv.v) * 100}%`,
            backgroundColor: primaryColor,
          }}
        />
      </div>

      {/* Hue Slider Bar */}
      <div
        ref={hueBarRef}
        onPointerDown={(e) => {
          draggingHueRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateHueFromPointer(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingHueRef.current) return;
          updateHueFromPointer(e.clientX);
        }}
        onPointerUp={() => {
          draggingHueRef.current = false;
        }}
        onPointerCancel={() => {
          draggingHueRef.current = false;
        }}
        className="touch-canvas relative mt-2.5 h-3.5 w-full rounded-full cursor-ew-resize border border-stone-600"
        style={{
          background:
            'linear-gradient(to right, #FF0000, #FFFF00, #00FF00, #00FFFF, #0000FF, #FF00FF, #FF0000)',
        }}
      >
        <div
          className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.65)]"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            backgroundColor: hueColor,
          }}
        />
      </div>

      {/* RGB Sliders */}
      <div className="mt-3 space-y-1.5">
        {(
          [
            { key: 'r', label: 'R', value: rgb.r, accent: 'accent-rose-500' },
            { key: 'g', label: 'G', value: rgb.g, accent: 'accent-emerald-500' },
            { key: 'b', label: 'B', value: rgb.b, accent: 'accent-sky-500' },
          ] as const
        ).map(({ key, label, value, accent }) => (
          <div key={key} className="flex items-center gap-2">
            <span className="w-3 text-[11px] font-bold text-stone-300">{label}</span>
            <input
              type="range"
              min={0}
              max={255}
              value={value}
              onChange={(e) => applyRgb({ ...rgb, [key]: Number(e.target.value) })}
              className={`flex-1 h-1.5 cursor-pointer ${accent}`}
            />
            <input
              type="number"
              min={0}
              max={255}
              value={value}
              onChange={(e) => applyRgb({ ...rgb, [key]: Number(e.target.value) })}
              className="w-12 rounded border border-stone-600 bg-stone-800 px-1.5 py-0.5 text-center text-[11px] font-mono text-stone-100 focus:border-amber-400 focus:outline-none"
            />
          </div>
        ))}
      </div>

      {/* HEX input + Copy */}
      <div className="mt-2.5 flex items-center gap-1.5">
        <span className="text-[11px] font-semibold text-stone-400">HEX</span>
        <input
          type="text"
          value={hexDraft}
          onChange={(e) => handleHexChange(e.target.value)}
          onBlur={() => setHexDraft(primaryColor.toUpperCase())}
          maxLength={7}
          className="flex-1 rounded border border-stone-600 bg-stone-800 px-2 py-1 font-mono text-xs uppercase text-stone-100 focus:border-amber-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => void handleCopyHex()}
          className="rounded border border-stone-600 bg-stone-700/80 px-2 py-1 text-[11px] font-semibold text-stone-200 hover:bg-stone-600 transition cursor-pointer"
        >
          {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
        </button>
      </div>

      {/* Recent Colors */}
      {recentColors.length > 0 && (
        <div className="mt-3">
          <p className="text-[10px] font-semibold text-stone-400 mb-1">สีล่าสุด</p>
          <div className="grid grid-cols-7 gap-1">
            {recentColors.slice(0, 14).map((hex) => (
              <button
                key={hex}
                type="button"
                title={hex}
                onClick={() => onChangePrimary(hex)}
                className={`h-5 w-full rounded border cursor-pointer transition ${
                  hex.toUpperCase() === primaryColor.toUpperCase()
                    ? 'border-amber-400 ring-1 ring-amber-400'
                    : 'border-stone-500/70 hover:scale-105'
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </div>
      )}

      {/* Starter Swatches */}
      <div className="mt-3">
        <p className="text-[10px] font-semibold text-stone-400 mb-1">สีพื้นฐาน</p>
        <div className="grid grid-cols-6 gap-1">
          {STARTER_SWATCHES.map((hex) => (
            <button
              key={hex}
              type="button"
              title={hex}
              onClick={() => onChangePrimary(hex)}
              className={`h-5 w-full rounded border cursor-pointer transition ${
                hex.toUpperCase() === primaryColor.toUpperCase()
                  ? 'border-amber-400 ring-1 ring-amber-400'
                  : 'border-stone-500/70 hover:scale-105'
              }`}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
