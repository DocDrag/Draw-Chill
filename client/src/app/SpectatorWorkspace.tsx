import { useEffect, useRef, useState } from 'react';
import { CANVAS_HEIGHT, CANVAS_WIDTH, type RoomState } from '../net/protocol';
import { RemoteCanvasRenderer } from '../canvas/spectator';
import {
  clampPan,
  DEFAULT_VIEWPORT,
  zoomAroundOffset,
  type ViewportTransform,
} from '../canvas/tools';
import { IconDownload, IconMaximize, IconMinimize } from '../components/Icons';

interface SpectatorWorkspaceProps {
  room: RoomState;
  leftRenderer: RemoteCanvasRenderer;
  rightRenderer: RemoteCanvasRenderer;
  isPortraitMobile: boolean;
  onRequestLandscapeFullscreen: () => void;
}

type FocusMode = 'split' | 'left' | 'right';

export function SpectatorWorkspace({
  room,
  leftRenderer,
  rightRenderer,
  isPortraitMobile,
  onRequestLandscapeFullscreen,
}: SpectatorWorkspaceProps) {
  const [focusMode, setFocusMode] = useState<FocusMode>('split');
  const [leftDrawing, setLeftDrawing] = useState(false);
  const [rightDrawing, setRightDrawing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [hideControls, setHideControls] = useState(false);
  const [viewport, setViewport] = useState<ViewportTransform>(DEFAULT_VIEWPORT);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const panRef = useRef<{ x: number; y: number } | null>(null);
  const pinchRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);
  const touchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());

  const drawer1 = room.participants.find((p) => p.role === 'drawer1') ?? null;
  const drawer2 = room.participants.find((p) => p.role === 'drawer2') ?? null;

  const isZoomed =
    Math.abs(viewport.zoom - 1) > 0.01 ||
    Math.abs(viewport.panX) > 1 ||
    Math.abs(viewport.panY) > 1;

  useEffect(() => {
    leftRenderer.setOnDrawingActivity(setLeftDrawing);
    rightRenderer.setOnDrawingActivity(setRightDrawing);
    return () => {
      leftRenderer.setOnDrawingActivity(null);
      rightRenderer.setOnDrawingActivity(null);
    };
  }, [leftRenderer, rightRenderer]);

  useEffect(() => {
    if (focusMode !== 'right' && leftCanvasRef.current) {
      leftRenderer.attach(leftCanvasRef.current);
    } else if (focusMode === 'right') {
      leftRenderer.attach(null);
    }
    if (focusMode !== 'left' && rightCanvasRef.current) {
      rightRenderer.attach(rightCanvasRef.current);
    } else if (focusMode === 'left') {
      rightRenderer.attach(null);
    }
    return () => {
      leftRenderer.attach(null);
      rightRenderer.attach(null);
    };
  }, [focusMode, leftRenderer, rightRenderer]);

  // Wheel zoom for inspecting details
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const offsetX = e.clientX - (rect.left + rect.width / 2);
      const offsetY = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setViewport((prev) => zoomAroundOffset(prev, prev.zoom * factor, offsetX, offsetY));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleSavePairPNG = async () => {
    setExporting(true);
    try {
      const blob = await RemoteCanvasRenderer.exportSideBySidePNG(
        leftRenderer,
        rightRenderer,
        room.topic,
        drawer1?.name ?? 'ผู้วาด 1',
        drawer2?.name ?? 'ผู้วาด 2'
      );
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `drawchill-${room.room_code}-pair.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setExporting(false);
    }
  };

  return (
    <main className="relative flex-1 min-h-0 flex flex-col bg-[#3a3835] overflow-hidden">
      {/* Portrait mobile rotate hint */}
      {isPortraitMobile && !hideControls && (
        <div className="shrink-0 bg-amber-500/95 text-stone-950 px-3 py-1.5 text-center text-xs font-semibold flex items-center justify-center gap-2">
          <span>หมุนหน้าจอเป็นแนวนอนเพื่อชมแบบ 2 ฝั่งเต็มตา</span>
          <button
            type="button"
            onClick={onRequestLandscapeFullscreen}
            className="rounded bg-stone-900 px-2 py-0.5 text-[11px] text-white cursor-pointer"
          >
            แนวนอนเต็มจอ
          </button>
        </div>
      )}

      {/* Spectator quick bar */}
      {!hideControls && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 bg-[#2d2b29] border-b border-stone-700 px-3 py-1">
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'split', label: 'ดูคู่ 50/50' },
                { id: 'left', label: 'ฝั่ง 1' },
                { id: 'right', label: 'ฝั่ง 2' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setFocusMode(item.id);
                  setViewport(DEFAULT_VIEWPORT);
                }}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                  focusMode === item.id
                    ? 'bg-amber-600 text-white'
                    : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
                }`}
              >
                {item.label}
              </button>
            ))}
            {isZoomed && (
              <button
                type="button"
                onClick={() => setViewport(DEFAULT_VIEWPORT)}
                className="rounded-lg bg-stone-700 px-2 py-1 text-[11px] font-semibold text-amber-200 cursor-pointer"
              >
                {Math.round(viewport.zoom * 100)}% รีเซ็ต
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setHideControls(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-stone-800 border border-stone-600 px-2.5 py-1 text-[11px] font-semibold text-stone-200 hover:bg-stone-700 cursor-pointer"
            >
              <IconMaximize size={12} />
              ซ่อนแถบ
            </button>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleSavePairPNG()}
              className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1 text-[11px] font-bold text-white hover:bg-teal-600 disabled:opacity-50 transition cursor-pointer"
            >
              <IconDownload size={12} />
              {exporting ? 'กำลังรวมภาพ...' : 'บันทึกรูปคู่'}
            </button>
          </div>
        </div>
      )}

      {/* Floating restore pill when viewing immersive */}
      {hideControls && (
        <button
          type="button"
          onClick={() => setHideControls(false)}
          className="absolute top-2.5 right-2.5 z-30 inline-flex items-center gap-1 rounded-full bg-stone-900/80 border border-white/20 px-3 py-1 text-xs font-semibold text-white shadow-lg backdrop-blur-xs cursor-pointer"
        >
          <IconMinimize size={13} />
          แสดงแถบ
        </button>
      )}

      {/* Zoomable / Pannable Viewer Stage */}
      <div
        ref={stageRef}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') {
            touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (touchesRef.current.size === 2) {
              const pts = Array.from(touchesRef.current.values());
              pinchRef.current = {
                dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
                midX: (pts[0].x + pts[1].x) / 2,
                midY: (pts[0].y + pts[1].y) / 2,
              };
              panRef.current = null;
              return;
            }
          }
          if (viewport.zoom > 1.01) {
            panRef.current = { x: e.clientX, y: e.clientY };
          }
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'touch' && touchesRef.current.has(e.pointerId)) {
            touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (touchesRef.current.size === 2 && pinchRef.current && stageRef.current) {
              const pts = Array.from(touchesRef.current.values());
              const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
              const midX = (pts[0].x + pts[1].x) / 2;
              const midY = (pts[0].y + pts[1].y) / 2;
              const rect = stageRef.current.getBoundingClientRect();
              const ox = midX - (rect.left + rect.width / 2);
              const oy = midY - (rect.top + rect.height / 2);
              if (pinchRef.current.dist > 4) {
                const scale = dist / pinchRef.current.dist;
                const dx = midX - pinchRef.current.midX;
                const dy = midY - pinchRef.current.midY;
                setViewport((prev) =>
                  zoomAroundOffset(
                    { ...prev, panX: prev.panX + dx, panY: prev.panY + dy },
                    prev.zoom * scale,
                    ox,
                    oy
                  )
                );
              }
              pinchRef.current = { dist, midX, midY };
              return;
            }
          }
          if (panRef.current) {
            const dx = e.clientX - panRef.current.x;
            const dy = e.clientY - panRef.current.y;
            panRef.current = { x: e.clientX, y: e.clientY };
            setViewport((prev) => {
              const clamped = clampPan(prev.panX + dx, prev.panY + dy, prev.zoom);
              return { ...prev, panX: clamped.panX, panY: clamped.panY };
            });
          }
        }}
        onPointerUp={(e) => {
          touchesRef.current.delete(e.pointerId);
          if (touchesRef.current.size < 2) pinchRef.current = null;
          panRef.current = null;
        }}
        onPointerCancel={(e) => {
          touchesRef.current.delete(e.pointerId);
          pinchRef.current = null;
          panRef.current = null;
        }}
        className="touch-canvas flex-1 min-h-0 overflow-hidden"
      >
        <div
          style={{
            transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0) scale(${viewport.zoom})`,
            transformOrigin: 'center center',
          }}
          className={`h-full w-full grid gap-2 p-2 sm:p-3 ${
            focusMode === 'split'
              ? isPortraitMobile
                ? 'grid-cols-1 grid-rows-2'
                : 'grid-cols-2 grid-rows-1'
              : 'grid-cols-1 grid-rows-1'
          }`}
        >
          {focusMode !== 'right' && (
            <section className="min-h-0 min-w-0 flex flex-col items-center justify-center rounded-xl bg-[#2f2d2a] p-2">
              {!hideControls && (
                <div className="shrink-0 mb-1.5 flex items-center gap-2 text-xs">
                  <span className="rounded-full bg-amber-500/90 px-2 py-0.5 font-bold text-stone-950">
                    ผู้วาด 1
                  </span>
                  <span className="font-semibold text-stone-100 truncate max-w-[140px]">
                    {drawer1?.name ?? '—'}
                  </span>
                  {drawer1 && !drawer1.connected && (
                    <span className="text-[10px] text-amber-300">(กำลังต่อกลับ)</span>
                  )}
                  {leftDrawing && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      กำลังวาด
                    </span>
                  )}
                </div>
              )}
              <div className="flex-1 w-full min-h-0 flex items-center justify-center overflow-hidden">
                <canvas
                  ref={leftCanvasRef}
                  width={CANVAS_WIDTH}
                  height={CANVAS_HEIGHT}
                  className="paper-shadow bg-white rounded-[2px] aspect-[4/5] max-h-full max-w-full w-auto h-auto"
                />
              </div>
            </section>
          )}

          {focusMode !== 'left' && (
            <section className="min-h-0 min-w-0 flex flex-col items-center justify-center rounded-xl bg-[#2f2d2a] p-2">
              {!hideControls && (
                <div className="shrink-0 mb-1.5 flex items-center gap-2 text-xs">
                  <span className="rounded-full bg-teal-500/90 px-2 py-0.5 font-bold text-stone-950">
                    ผู้วาด 2
                  </span>
                  <span className="font-semibold text-stone-100 truncate max-w-[140px]">
                    {drawer2?.name ?? '—'}
                  </span>
                  {drawer2 && !drawer2.connected && (
                    <span className="text-[10px] text-amber-300">(กำลังต่อกลับ)</span>
                  )}
                  {rightDrawing && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                      กำลังวาด
                    </span>
                  )}
                </div>
              )}
              <div className="flex-1 w-full min-h-0 flex items-center justify-center overflow-hidden">
                <canvas
                  ref={rightCanvasRef}
                  width={CANVAS_WIDTH}
                  height={CANVAS_HEIGHT}
                  className="paper-shadow bg-white rounded-[2px] aspect-[4/5] max-h-full max-w-full w-auto h-auto"
                />
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
