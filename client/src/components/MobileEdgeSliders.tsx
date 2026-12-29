import { useRef, useState } from 'react';
import { IconSwap } from './Icons';

interface MobileEdgeSlidersProps {
  size: number;
  opacity: number; // 0.01..1
  color: string;
  primaryColor: string;
  secondaryColor: string;
  canvasScale: number;
  isEraser: boolean;
  onChangeSize: (size: number) => void;
  onChangeOpacity: (opacity: number) => void;
  onSwapColors: () => void;
}

/**
 * Responsive mobile/tablet brush sliders (< lg):
 * - Portrait: docked full-width 2-row horizontal strip (ibis Paint X style) right above the bottom bar, no canvas overlap.
 * - Landscape: compact floating vertical edge sliders on the left (Procreate style) with quick color swap, safely bounded between header and bottom bar.
 */
export function MobileEdgeSliders({
  size,
  opacity,
  color,
  primaryColor,
  secondaryColor,
  canvasScale,
  isEraser,
  onChangeSize,
  onChangeOpacity,
  onSwapColors,
}: MobileEdgeSlidersProps) {
  const [dragging, setDragging] = useState<'none' | 'size' | 'opacity'>('none');

  // Horizontal tracks (portrait)
  const hSizeTrackRef = useRef<HTMLDivElement | null>(null);
  const hOpacityTrackRef = useRef<HTMLDivElement | null>(null);

  // Vertical tracks (landscape)
  const vSizeTrackRef = useRef<HTMLDivElement | null>(null);
  const vOpacityTrackRef = useRef<HTMLDivElement | null>(null);

  const ratioToSize = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    // Slight curve so small brush sizes (1..25px) are easy to hit with a thumb
    const curved = Math.pow(clamped, 1.5);
    return Math.max(1, Math.min(200, Math.round(1 + curved * 199)));
  };

  // Inverse of curve for thumb placement so thumb always matches touch position accurately
  const sizeRatio = Math.pow(Math.max(0, Math.min(1, (size - 1) / 199)), 1 / 1.5);
  const sizePct = sizeRatio * 100;
  const opacityPct = Math.round(opacity * 100);

  const updateHorizontalSize = (clientX: number) => {
    const el = hSizeTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    onChangeSize(ratioToSize((clientX - rect.left) / rect.width));
  };

  const updateHorizontalOpacity = (clientX: number) => {
    const el = hOpacityTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    onChangeOpacity(Math.max(1, Math.min(100, Math.round(ratio * 100))) / 100);
  };

  const updateVerticalSize = (clientY: number) => {
    const el = vSizeTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    onChangeSize(ratioToSize(1 - (clientY - rect.top) / rect.height));
  };

  const updateVerticalOpacity = (clientY: number) => {
    const el = vOpacityTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    onChangeOpacity(Math.max(1, Math.min(100, Math.round(ratio * 100))) / 100);
  };

  const previewDiameter = Math.max(6, Math.min(150, size * canvasScale));

  return (
    <>
      {/* PORTRAIT: docked full-width 2-row horizontal strip (zero overlap with canvas) */}
      <div className="lg:hidden landscape:hidden shrink-0 w-full border-t border-stone-700 bg-[#262422] px-3 py-1.5 space-y-1 select-none">
        {/* Size row */}
        <div className="flex items-center gap-2.5 h-6">
          <span className="w-8 shrink-0 text-[11px] font-bold text-stone-300">ขนาด</span>
          <div
            ref={hSizeTrackRef}
            onPointerDown={(e) => {
              setDragging('size');
              e.currentTarget.setPointerCapture(e.pointerId);
              updateHorizontalSize(e.clientX);
            }}
            onPointerMove={(e) => {
              if (dragging !== 'size') return;
              updateHorizontalSize(e.clientX);
            }}
            onPointerUp={() => setDragging('none')}
            onPointerCancel={() => setDragging('none')}
            title="ขนาดหัวแปรง"
            className="touch-canvas flex-1 h-7 flex items-center cursor-pointer"
          >
            <div className="relative w-full h-1.5 rounded-full bg-white/20">
              <div
                className="absolute left-0 inset-y-0 bg-amber-400 rounded-full"
                style={{ width: `${Math.max(2, sizePct)}%` }}
              />
              <span
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4.5 h-4.5 rounded-full bg-white border-2 border-amber-500 shadow-md"
                style={{ left: `${sizePct}%` }}
              />
            </div>
          </div>
          <span className="w-11 shrink-0 text-right font-mono text-[11px] font-semibold text-stone-200">
            {size} px
          </span>
        </div>

        {/* Opacity row */}
        <div className="flex items-center gap-2.5 h-6">
          <span className="w-8 shrink-0 text-[11px] font-bold text-stone-300">ทึบ</span>
          <div
            ref={hOpacityTrackRef}
            onPointerDown={(e) => {
              setDragging('opacity');
              e.currentTarget.setPointerCapture(e.pointerId);
              updateHorizontalOpacity(e.clientX);
            }}
            onPointerMove={(e) => {
              if (dragging !== 'opacity') return;
              updateHorizontalOpacity(e.clientX);
            }}
            onPointerUp={() => setDragging('none')}
            onPointerCancel={() => setDragging('none')}
            title="ความทึบ"
            className="touch-canvas flex-1 h-7 flex items-center cursor-pointer"
          >
            <div className="relative w-full h-1.5 rounded-full bg-white/20">
              <div
                className="absolute left-0 inset-y-0 bg-teal-400 rounded-full"
                style={{ width: `${Math.max(2, opacityPct)}%` }}
              />
              <span
                className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4.5 h-4.5 rounded-full bg-white border-2 border-teal-500 shadow-md"
                style={{ left: `${opacityPct}%` }}
              />
            </div>
          </div>
          <span className="w-11 shrink-0 text-right font-mono text-[11px] font-semibold text-stone-200">
            {opacityPct} %
          </span>
        </div>
      </div>

      {/* LANDSCAPE: compact left-edge vertical sliders with quick swap, safely inside header..bottom-bar gap */}
      <div className="hidden max-lg:landscape:flex fixed left-1.5 top-[48px] bottom-[60px] z-20 flex-col items-center justify-center gap-1 select-none pointer-events-none">
        <span className="text-[9px] font-bold text-white/85 drop-shadow leading-none">ขนาด</span>

        {/* Size vertical slider */}
        <div
          ref={vSizeTrackRef}
          onPointerDown={(e) => {
            setDragging('size');
            e.currentTarget.setPointerCapture(e.pointerId);
            updateVerticalSize(e.clientY);
          }}
          onPointerMove={(e) => {
            if (dragging !== 'size') return;
            updateVerticalSize(e.clientY);
          }}
          onPointerUp={() => setDragging('none')}
          onPointerCancel={() => setDragging('none')}
          title="ขนาดหัวแปรง"
          className="pointer-events-auto touch-canvas relative w-7 h-20 rounded-full bg-stone-900/55 border border-white/15 backdrop-blur-xs flex items-center justify-center cursor-pointer"
        >
          <div className="relative w-1 h-14 rounded-full bg-white/25">
            <div
              className="absolute bottom-0 inset-x-0 bg-amber-400 rounded-full"
              style={{ height: `${Math.max(3, sizePct)}%` }}
            />
            <span
              className="pointer-events-none absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-4 h-4 rounded-full bg-white border-2 border-amber-500 shadow-md"
              style={{ bottom: `${sizePct}%` }}
            />
          </div>
        </div>

        {/* Quick color swap */}
        <button
          type="button"
          onClick={onSwapColors}
          title="สลับสีหลัก/รอง"
          className="pointer-events-auto my-0.5 relative h-7 w-7 rounded-full bg-stone-900/60 border border-white/20 backdrop-blur-xs flex items-center justify-center shadow-md cursor-pointer"
        >
          <span
            className="absolute bottom-1 right-1 h-3 w-3 rounded-full border border-white/80"
            style={{ backgroundColor: secondaryColor }}
          />
          <span
            className="absolute top-1 left-1 h-3 w-3 rounded-full border-2 border-white"
            style={{ backgroundColor: primaryColor }}
          />
          <IconSwap size={9} className="text-white/90 drop-shadow relative z-10 opacity-0" />
        </button>

        {/* Opacity vertical slider */}
        <div
          ref={vOpacityTrackRef}
          onPointerDown={(e) => {
            setDragging('opacity');
            e.currentTarget.setPointerCapture(e.pointerId);
            updateVerticalOpacity(e.clientY);
          }}
          onPointerMove={(e) => {
            if (dragging !== 'opacity') return;
            updateVerticalOpacity(e.clientY);
          }}
          onPointerUp={() => setDragging('none')}
          onPointerCancel={() => setDragging('none')}
          title="ความทึบ"
          className="pointer-events-auto touch-canvas relative w-7 h-20 rounded-full bg-stone-900/55 border border-white/15 backdrop-blur-xs flex items-center justify-center cursor-pointer"
        >
          <div className="relative w-1 h-14 rounded-full bg-white/25">
            <div
              className="absolute bottom-0 inset-x-0 bg-teal-400 rounded-full"
              style={{ height: `${Math.max(3, opacityPct)}%` }}
            />
            <span
              className="pointer-events-none absolute left-1/2 -translate-x-1/2 translate-y-1/2 w-4 h-4 rounded-full bg-white border-2 border-teal-500 shadow-md"
              style={{ bottom: `${opacityPct}%` }}
            />
          </div>
        </div>

        <span className="text-[9px] font-bold text-white/85 drop-shadow leading-none">ทึบ</span>
      </div>

      {/* Live centered HUD while sliding */}
      {dragging !== 'none' && (
        <div className="lg:hidden pointer-events-none fixed inset-0 z-40 flex flex-col items-center justify-center">
          <div className="flex flex-col items-center gap-2 rounded-2xl bg-stone-900/80 border border-white/15 px-5 py-4 backdrop-blur-xs shadow-2xl">
            <div
              className="rounded-full shadow-inner border border-white/60"
              style={{
                width: `${previewDiameter}px`,
                height: `${previewDiameter}px`,
                backgroundColor: isEraser ? '#a8a29e' : color,
                opacity,
              }}
            />
            <span className="font-mono text-sm font-bold text-white">
              {dragging === 'size' ? `ขนาด ${size} px` : `ความทึบ ${opacityPct}%`}
            </span>
          </div>
        </div>
      )}
    </>
  );
}
