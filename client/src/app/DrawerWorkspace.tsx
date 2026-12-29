import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  encodeLayerImageFrame,
  encodeStrokeBegin,
  encodeStrokeEnd,
  encodeStrokePoints,
  OP_LAYER_REPLACE,
  OP_LAYER_SNAPSHOT,
  type CanvasMetaMsg,
  type ClientMessage,
  type DecodedBinaryFrame,
  type DrawerSlot,
  type Participant,
  type Role,
  type WirePoint,
} from '../net/protocol';
import type { BrushPreset, EraserMode, ShapeKind, ToolType } from '../canvas/brushes';
import {
  CanvasEngine,
  type HistorySnapshot,
  type LayerInfo,
  type LayerPropsSnapshot,
  type SyncOperation,
} from '../canvas/engine';
import { decodeImageBytes, encodeCanvasImage, releaseDecodedImage } from '../canvas/snapshot';
import {
  clampPan,
  DEFAULT_VIEWPORT,
  resolveToolShortcut,
  stepBrushSize,
  zoomAroundOffset,
  type ViewportTransform,
} from '../canvas/tools';
import { copyToClipboard } from '../utils/clipboard';
import { ColorPickerPanel } from '../components/ColorPickerPanel';
import { BrushSettingsPanel } from '../components/BrushSettingsPanel';
import { LayersPanel } from '../components/LayersPanel';
import { ShortcutsModal } from '../components/ShortcutsModal';
import { MobileEdgeSliders } from '../components/MobileEdgeSliders';
import { TopicBar } from '../components/TopicBar';
import { RoomCapacityControl } from '../components/RoomCapacityControl';
import {
  IconBrush,
  IconDownload,
  IconEraser,
  IconExitFullscreen,
  IconEye,
  IconEyedropper,
  IconFill,
  IconFlipH,
  IconFullscreen,
  IconHand,
  IconLayers,
  IconMaximize,
  IconMenu,
  IconMinimize,
  IconMoreGrid,
  IconMove,
  IconPanelHide,
  IconRedo,
  IconShape,
  IconUndo,
} from '../components/Icons';

export interface DrawerSyncHandle {
  applyMeta: (meta: CanvasMetaMsg) => void;
  applyBinary: (frame: DecodedBinaryFrame) => void;
}

interface DrawerWorkspaceProps {
  roomCode: string;
  topic: string;
  isHost: boolean;
  spectatorCount: number;
  participantCount: number;
  maxParticipants: number;
  drawerName: string;
  role: Role;
  slot: DrawerSlot;
  isPeeking: boolean;
  theme: 'light' | 'dark';
  otherDrawer: Participant | null;
  sendControl: (msg: ClientMessage) => void;
  sendBinary: (buf: ArrayBuffer) => void;
  onSetTopic: (topic: string) => void;
  onSetPeek: (peeking: boolean) => void;
  onSetMaxParticipants: (maxParticipants: number) => void;
  onToggleTheme: () => void;
  onReturnToLobby: () => void;
  onLeaveRoom: () => void;
}

const MAX_RECENT_COLORS = 14;
const POINT_FLUSH_MS = 32;
const SNAPSHOT_DEBOUNCE_MS = 2200;
const SNAPSHOT_FORCE_EVERY_STROKES = 15;
const SPRING_HOLD_MS = 240;

const DESKTOP_TOOLS: { id: ToolType; label: string; key: string; Icon: typeof IconBrush }[] = [
  { id: 'brush', label: 'พู่กัน', key: 'B', Icon: IconBrush },
  { id: 'eraser', label: 'ยางลบ', key: 'E', Icon: IconEraser },
  { id: 'fill', label: 'ถังสี', key: 'G', Icon: IconFill },
  { id: 'eyedropper', label: 'ดูดสี', key: 'I', Icon: IconEyedropper },
  { id: 'shape', label: 'รูปทรง', key: 'U', Icon: IconShape },
  { id: 'move', label: 'ขยับภาพ', key: 'V', Icon: IconMove },
  { id: 'pan', label: 'เลื่อนกระดาษ', key: 'H', Icon: IconHand },
];

type MobilePopover = 'none' | 'brush' | 'eraser' | 'fill' | 'more' | 'color' | 'layers' | 'menu' | 'topic';

export const DrawerWorkspace = forwardRef<DrawerSyncHandle, DrawerWorkspaceProps>(
  function DrawerWorkspace(
    {
      roomCode,
      topic,
      isHost,
      spectatorCount,
      participantCount,
      maxParticipants,
      drawerName,
      role,
      slot,
      isPeeking,
      theme,
      otherDrawer,
      sendControl,
      sendBinary,
      onSetTopic,
      onSetPeek,
      onSetMaxParticipants,
      onToggleTheme,
      onReturnToLobby,
      onLeaveRoom,
    },
    ref
  ) {
    const [tool, setTool] = useState<ToolType>('brush');
    const [brush, setBrush] = useState<BrushPreset>('round');
    const [eraserMode, setEraserMode] = useState<EraserMode>('hard');
    const [shapeKind, setShapeKind] = useState<ShapeKind>('rect');
    const [shapeFilled, setShapeFilled] = useState<boolean>(false);
    const [fillTolerance, setFillTolerance] = useState<number>(32);
    const [fillSampleAllLayers, setFillSampleAllLayers] = useState<boolean>(false);
    const [fillBusy, setFillBusy] = useState<boolean>(false);
    const [spacePanning, setSpacePanning] = useState<boolean>(false);
    const [mirrored, setMirrored] = useState<boolean>(false);
    const [zenMode, setZenMode] = useState<boolean>(false);
    const [stylusOnly, setStylusOnly] = useState<boolean>(false);
    const [longPressEyedropper, setLongPressEyedropper] = useState<boolean>(true);
    const [desktopRightTab, setDesktopRightTab] = useState<'color' | 'tool'>('color');

    const [primaryColor, setPrimaryColor] = useState<string>('#1C1917');
    const [secondaryColor, setSecondaryColor] = useState<string>('#FFFFFF');
    const [recentColors, setRecentColors] = useState<string[]>(['#1C1917']);
    const [size, setSize] = useState<number>(8);
    const [opacity, setOpacity] = useState<number>(1);
    const [stabilizer, setStabilizer] = useState<number>(3);
    const [history, setHistory] = useState<HistorySnapshot>({
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
    });
    const [layers, setLayers] = useState<LayerInfo[]>([
      { id: 1, name: 'เลเยอร์ 1', visible: true, opacity: 100, alphaLock: false, thumbnailUrl: '' },
    ]);
    const [activeLayerId, setActiveLayerId] = useState<number>(1);
    const [backgroundColor, setBackgroundColor] = useState<string>('#FFFFFF');

    const [viewport, setViewport] = useState<ViewportTransform>(DEFAULT_VIEWPORT);
    const [fitSize, setFitSize] = useState<{ w: number; h: number }>({ w: 480, h: 600 });
    const [mobilePopover, setMobilePopover] = useState<MobilePopover>('none');
    const [lastExtraTool, setLastExtraTool] = useState<
      'shape' | 'move' | 'eyedropper' | 'pan' | null
    >(null);
    const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
    const [confirmClearOpen, setConfirmClearOpen] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [toast, setToast] = useState<string | null>(null);
    const [copiedLink, setCopiedLink] = useState(false);

    const stageAreaRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const cursorRingRef = useRef<HTMLDivElement | null>(null);
    const engineRef = useRef<CanvasEngine | null>(null);
    const toastTimerRef = useRef<number | null>(null);

    const slotRef = useRef<DrawerSlot>(slot);
    const sendControlRef = useRef(sendControl);
    const sendBinaryRef = useRef(sendBinary);
    slotRef.current = slot;
    sendControlRef.current = sendControl;
    sendBinaryRef.current = sendBinary;

    const pendingPointsRef = useRef<WirePoint[]>([]);
    const flushTimerRef = useRef<number | null>(null);
    const dirtySnapshotLayersRef = useRef<Map<number, number>>(new Map());
    const snapshotTimerRef = useRef<number | null>(null);
    const strokesSinceSnapshotRef = useRef<number>(0);
    const restoreQueueRef = useRef<Promise<void>>(Promise.resolve());

    // Spring-loaded tool hold state (e.g. holding E erases, releasing snaps back to brush)
    const toolRef = useRef<ToolType>(tool);
    const springHoldRef = useRef<{ code: string; prevTool: ToolType; downAt: number } | null>(null);
    const sizeRef = useRef(size);
    const fitSizeRef = useRef(fitSize);
    const viewportRef = useRef(viewport);
    const scaleRef = useRef(1);
    sizeRef.current = size;
    toolRef.current = tool;
    fitSizeRef.current = fitSize;
    viewportRef.current = viewport;
    scaleRef.current = (fitSize.w * viewport.zoom) / CANVAS_WIDTH;

    const layersRef = useRef(layers);
    layersRef.current = layers;

    const zoomPct = Math.round(viewport.zoom * 100);
    const isViewportModified =
      Math.abs(viewport.zoom - 1) > 0.01 ||
      Math.abs(viewport.panX) > 1 ||
      Math.abs(viewport.panY) > 1;

    const showToast = useCallback((msg: string) => {
      setToast(msg);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 1800);
    }, []);

    const flushPendingPoints = useCallback(() => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      const pts = pendingPointsRef.current;
      if (pts.length === 0) return;
      pendingPointsRef.current = [];
      let idx = 0;
      while (idx < pts.length) {
        const chunk = pts.slice(idx, idx + 120);
        sendBinaryRef.current(encodeStrokePoints(slotRef.current, chunk));
        idx += 120;
      }
    }, []);

    const uploadLayerImage = useCallback(
      async (
        op: typeof OP_LAYER_SNAPSHOT | typeof OP_LAYER_REPLACE,
        layerId: number,
        strokeSeq: number,
        canvas: HTMLCanvasElement
      ) => {
        try {
          const { mime, bytes } = await encodeCanvasImage(canvas);
          sendBinaryRef.current(
            encodeLayerImageFrame(op, slotRef.current, layerId, mime, strokeSeq, bytes)
          );
        } catch {
          // Ignore rare encoding failures.
        }
      },
      []
    );

    const runSyncOperations = useCallback(
      (ops: SyncOperation[]) => {
        for (const op of ops) {
          if (op.type === 'control') {
            sendControlRef.current(op.msg);
          } else {
            dirtySnapshotLayersRef.current.delete(op.layerId);
            void uploadLayerImage(OP_LAYER_REPLACE, op.layerId, op.strokeSeq, op.canvas);
          }
        }
      },
      [uploadLayerImage]
    );

    const flushSnapshots = useCallback(() => {
      if (snapshotTimerRef.current !== null) {
        window.clearTimeout(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
      const engine = engineRef.current;
      if (!engine || engine.isCurrentlyStroking()) return;
      const entries = Array.from(dirtySnapshotLayersRef.current.entries());
      if (entries.length === 0) return;
      dirtySnapshotLayersRef.current.clear();
      strokesSinceSnapshotRef.current = 0;

      for (const [layerId, seq] of entries) {
        const layerCanvas = engine.getLayerCanvas(layerId);
        if (layerCanvas) {
          void uploadLayerImage(OP_LAYER_SNAPSHOT, layerId, seq, layerCanvas);
        }
      }
    }, [uploadLayerImage]);

    const scheduleSnapshot = useCallback(
      (layerId: number, seq: number) => {
        dirtySnapshotLayersRef.current.set(layerId, seq);
        strokesSinceSnapshotRef.current += 1;
        if (strokesSinceSnapshotRef.current >= SNAPSHOT_FORCE_EVERY_STROKES) {
          flushSnapshots();
          return;
        }
        if (snapshotTimerRef.current !== null) {
          window.clearTimeout(snapshotTimerRef.current);
        }
        snapshotTimerRef.current = window.setTimeout(() => {
          snapshotTimerRef.current = null;
          flushSnapshots();
        }, SNAPSHOT_DEBOUNCE_MS);
      },
      [flushSnapshots]
    );

    const pushRecentColor = useCallback((hex: string) => {
      const normalized = hex.toUpperCase();
      setRecentColors((prev) => {
        const next = [normalized, ...prev.filter((c) => c.toUpperCase() !== normalized)];
        return next.slice(0, MAX_RECENT_COLORS);
      });
    }, []);

    const handleZoomBy = useCallback((factor: number) => {
      setViewport((prev) => zoomAroundOffset(prev, prev.zoom * factor, 0, 0));
    }, []);

    const handleZoomReset = useCallback(() => {
      setViewport(DEFAULT_VIEWPORT);
    }, []);

    const handleToggleMirror = useCallback(() => {
      setMirrored((m) => {
        const next = !m;
        showToast(next ? 'เปิดมุมมองกระจกเงา (M)' : 'ปิดมุมมองกระจกเงา');
        return next;
      });
    }, [showToast]);

    // Expose self-restore handle for F5 reconnect.
    useImperativeHandle(ref, () => ({
      applyMeta: (meta: CanvasMetaMsg) => {
        restoreQueueRef.current = restoreQueueRef.current
          .then(() => {
            engineRef.current?.applySyncMeta(meta);
          })
          .catch(() => {});
      },
      applyBinary: (frame: DecodedBinaryFrame) => {
        restoreQueueRef.current = restoreQueueRef.current
          .then(async () => {
            const engine = engineRef.current;
            if (!engine) return;
            if (frame.op === OP_LAYER_SNAPSHOT || frame.op === OP_LAYER_REPLACE) {
              const decoded = await decodeImageBytes(frame.mime, frame.bytes);
              try {
                engine.applySyncLayerImage(frame.layerId, frame.strokeSeq, decoded);
              } finally {
                releaseDecodedImage(decoded);
              }
            } else {
              engine.applySyncBinaryFrame(frame);
            }
          })
          .catch(() => {});
      },
    }));

    // Create CanvasEngine once and attach to display canvas.
    useEffect(() => {
      const engine = new CanvasEngine({
        onHistoryChange: (snap) => setHistory(snap),
        onColorUsed: (hex) => pushRecentColor(hex),
        onColorPicked: (hex) => {
          setPrimaryColor(hex);
          pushRecentColor(hex);
        },
        onFillBusyChange: (busy) => setFillBusy(busy),
        onGestureNotice: (text) => showToast(text),
        onBrushSizeDrag: (nextSize) => setSize(nextSize),
        onSyncOperations: runSyncOperations,
        onPanDelta: (dx, dy) => {
          setViewport((prev) => {
            const clamped = clampPan(prev.panX + dx, prev.panY + dy, prev.zoom);
            return { ...prev, panX: clamped.panX, panY: clamped.panY };
          });
        },
        onPinchZoom: (scaleFactor, centerClientX, centerClientY, dx, dy) => {
          const el = stageAreaRef.current;
          if (!el) return;
          const rect = el.getBoundingClientRect();
          const offsetX = centerClientX - (rect.left + rect.width / 2);
          const offsetY = centerClientY - (rect.top + rect.height / 2);
          setViewport((prev) => {
            const panned = {
              ...prev,
              panX: prev.panX + dx,
              panY: prev.panY + dy,
            };
            return zoomAroundOffset(panned, panned.zoom * scaleFactor, offsetX, offsetY);
          });
        },
        onLayersChange: (nextLayers, nextActiveId, nextBg) => {
          setLayers(nextLayers);
          setActiveLayerId(nextActiveId);
          setBackgroundColor(nextBg);
        },
        onCursorUpdate: ({ visible, clientX, clientY }) => {
          const ring = cursorRingRef.current;
          if (!ring) return;
          if (!visible) {
            ring.style.opacity = '0';
            return;
          }
          const diameter = Math.max(4, sizeRef.current * scaleRef.current);
          ring.style.width = `${diameter}px`;
          ring.style.height = `${diameter}px`;
          ring.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) translate(-50%, -50%)`;
          ring.style.borderColor =
            toolRef.current === 'eraser' ? '#f59e0b' : 'rgba(255,255,255,0.9)';
          ring.style.opacity = '1';
        },
        onStrokeBeginSync: ({ layerId, style: st, strokeSeq, firstPoint }) => {
          const syncTool = st.tool === 'eraser' ? 'eraser' : 'brush';
          sendBinaryRef.current(
            encodeStrokeBegin({
              slot: slotRef.current,
              layerId,
              tool: syncTool,
              brush: st.brush,
              eraserMode: st.eraserMode,
              color: st.color,
              opacity: st.opacity,
              size: st.size,
              seed: st.seed,
              strokeSeq,
              alphaLock: st.alphaLock,
            })
          );
          pendingPointsRef.current.push(firstPoint);
          if (flushTimerRef.current === null) {
            flushTimerRef.current = window.setTimeout(flushPendingPoints, POINT_FLUSH_MS);
          }
        },
        onStrokePointsSync: (pts) => {
          pendingPointsRef.current.push(...pts);
          if (pendingPointsRef.current.length >= 64) {
            flushPendingPoints();
          } else if (flushTimerRef.current === null) {
            flushTimerRef.current = window.setTimeout(flushPendingPoints, POINT_FLUSH_MS);
          }
        },
        onStrokeEndSync: ({ layerId, strokeSeq }) => {
          flushPendingPoints();
          sendBinaryRef.current(encodeStrokeEnd(slotRef.current));
          scheduleSnapshot(layerId, strokeSeq);
        },
        onLayerReplacedSync: ({ layerId, strokeSeq, canvas }) => {
          dirtySnapshotLayersRef.current.delete(layerId);
          void uploadLayerImage(OP_LAYER_REPLACE, layerId, strokeSeq, canvas);
        },
      });
      engineRef.current = engine;

      if (canvasRef.current) {
        engine.attach(canvasRef.current);
      }

      return () => {
        flushPendingPoints();
        if (snapshotTimerRef.current !== null) {
          window.clearTimeout(snapshotTimerRef.current);
          snapshotTimerRef.current = null;
        }
        if (toastTimerRef.current !== null) {
          window.clearTimeout(toastTimerRef.current);
          toastTimerRef.current = null;
        }
        engine.detach();
        engineRef.current = null;
      };
    }, [flushPendingPoints, pushRecentColor, runSyncOperations, scheduleSnapshot, showToast, uploadLayerImage]);

    // Sync tool/settings into Pure-TS CanvasEngine.
    useEffect(() => {
      engineRef.current?.setTool(tool);
    }, [tool]);
    useEffect(() => {
      engineRef.current?.setBrush(brush);
    }, [brush]);
    useEffect(() => {
      engineRef.current?.setEraserMode(eraserMode);
    }, [eraserMode]);
    useEffect(() => {
      engineRef.current?.setShapeKind(shapeKind);
    }, [shapeKind]);
    useEffect(() => {
      engineRef.current?.setShapeFilled(shapeFilled);
    }, [shapeFilled]);
    useEffect(() => {
      engineRef.current?.setFillTolerance(fillTolerance);
    }, [fillTolerance]);
    useEffect(() => {
      engineRef.current?.setFillSampleAllLayers(fillSampleAllLayers);
    }, [fillSampleAllLayers]);
    useEffect(() => {
      engineRef.current?.setColor(primaryColor);
    }, [primaryColor]);
    useEffect(() => {
      engineRef.current?.setSize(size);
    }, [size]);
    useEffect(() => {
      engineRef.current?.setOpacity(opacity);
    }, [opacity]);
    useEffect(() => {
      engineRef.current?.setStabilizer(stabilizer);
    }, [stabilizer]);
    useEffect(() => {
      engineRef.current?.setSpacePanning(spacePanning);
    }, [spacePanning]);
    useEffect(() => {
      engineRef.current?.setMirrored(mirrored);
    }, [mirrored]);
    useEffect(() => {
      engineRef.current?.setStylusOnly(stylusOnly);
    }, [stylusOnly]);
    useEffect(() => {
      engineRef.current?.setLongPressEyedropper(longPressEyedropper);
    }, [longPressEyedropper]);

    // Fit 4:5 canvas cleanly inside center stage.
    useEffect(() => {
      const el = stageAreaRef.current;
      if (!el) return;

      const computeFit = () => {
        const pad = window.innerWidth < 1024 ? 10 : 18;
        const availW = Math.max(120, el.clientWidth - pad * 2);
        const availH = Math.max(150, el.clientHeight - pad * 2);
        const aspect = CANVAS_WIDTH / CANVAS_HEIGHT;
        let w = availW;
        let h = w / aspect;
        if (h > availH) {
          h = availH;
          w = h * aspect;
        }
        setFitSize({ w: Math.floor(w), h: Math.floor(h) });
      };

      computeFit();
      const ro = new ResizeObserver(computeFit);
      ro.observe(el);
      return () => ro.disconnect();
    }, [zenMode]);

    // Mouse wheel zoom centered on cursor.
    useEffect(() => {
      const el = stageAreaRef.current;
      if (!el) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const offsetX = e.clientX - (rect.left + rect.width / 2);
        const offsetY = e.clientY - (rect.top + rect.height / 2);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        setViewport((prev) => zoomAroundOffset(prev, prev.zoom * factor, offsetX, offsetY));
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, []);

    const handleSwapColors = useCallback(() => {
      setPrimaryColor((prevP) => {
        setSecondaryColor(prevP);
        return secondaryColor;
      });
    }, [secondaryColor]);

    const handleUndo = useCallback(() => {
      if (engineRef.current?.undo()) {
        showToast('↩ ย้อนกลับแล้ว');
      }
    }, [showToast]);

    const handleRedo = useCallback(() => {
      if (engineRef.current?.redo()) {
        showToast('↪ ทำซ้ำแล้ว');
      }
    }, [showToast]);

    // Sync browser fullscreen state (URL bar hide/show on Android & desktop browsers).
    useEffect(() => {
      const readFullscreenEl = () => {
        const doc = document as Document & { webkitFullscreenElement?: Element | null };
        return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      };
      const onFullscreenChange = () => {
        setIsBrowserFullscreen(Boolean(readFullscreenEl()));
      };
      onFullscreenChange();
      document.addEventListener('fullscreenchange', onFullscreenChange);
      document.addEventListener('webkitfullscreenchange', onFullscreenChange);
      return () => {
        document.removeEventListener('fullscreenchange', onFullscreenChange);
        document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      };
    }, []);

    const handleToggleBrowserFullscreen = useCallback(async () => {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      const activeEl = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
      if (activeEl) {
        try {
          if (doc.exitFullscreen) {
            await doc.exitFullscreen();
          } else if (doc.webkitExitFullscreen) {
            await doc.webkitExitFullscreen();
          }
        } catch {
          // Ignore exit errors.
        }
        return;
      }

      if (el.requestFullscreen) {
        try {
          await el.requestFullscreen();
          return;
        } catch {
          // Fall through to helpful toast below.
        }
      } else if (el.webkitRequestFullscreen) {
        try {
          await el.webkitRequestFullscreen();
          return;
        } catch {
          // Fall through to helpful toast below.
        }
      }
      showToast('อุปกรณ์นี้ไม่รองรับซ่อนแถบ URL ด้วยปุ่ม (บน iPhone: แชร์ → เพิ่มไปยังหน้าจอโฮม)');
    }, [showToast]);

    const handleExportPNG = useCallback(async () => {
      const blob = await engineRef.current?.exportPNG();
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `drawchill-${roomCode}-${role}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('บันทึกภาพ PNG แล้ว');
    }, [roomCode, role, showToast]);

    const handleCopyInvite = useCallback(async () => {
      const url = `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`;
      if (await copyToClipboard(url)) {
        setCopiedLink(true);
        window.setTimeout(() => setCopiedLink(false), 1600);
      }
    }, [roomCode]);

    const handleConfirmClear = () => {
      engineRef.current?.clearActiveLayer();
      setConfirmClearOpen(false);
      showToast('ล้างเลเยอร์แล้ว (กด Undo ย้อนได้)');
    };

    // Layer handlers (history + sync are handled inside CanvasEngine via onSyncOperations!)
    const handleAddLayer = () => {
      const created = engineRef.current?.addLayer();
      if (created) showToast(`เพิ่ม ${created.name}`);
    };

    const handleDuplicateLayer = (id: number) => {
      const copy = engineRef.current?.duplicateLayer(id);
      if (copy) showToast(`ทำสำเนา ${copy.name}`);
    };

    const handleDeleteLayer = (id: number) => {
      if (engineRef.current?.deleteLayer(id)) {
        dirtySnapshotLayersRef.current.delete(id);
        showToast('ลบเลเยอร์แล้ว (กด Undo ย้อนได้)');
      }
    };

    const handleMoveLayer = (id: number, dir: 'up' | 'down') => {
      engineRef.current?.moveLayer(id, dir);
    };

    const handleReorderLayers = (order: number[]) => {
      engineRef.current?.reorderLayersByIds(order);
    };

    const handleUpdateLayer = (
      id: number,
      patch: { name?: string; visible?: boolean; opacityPct?: number; alphaLock?: boolean },
      options?: { recordHistory?: boolean; beforeOpacityPct?: number }
    ) => {
      let beforeOverride: LayerPropsSnapshot | undefined;
      if (options?.beforeOpacityPct !== undefined) {
        const cur = layersRef.current.find((l) => l.id === id);
        if (cur) {
          beforeOverride = {
            name: cur.name,
            visible: cur.visible,
            opacity: options.beforeOpacityPct,
            alphaLock: cur.alphaLock,
          };
        }
      }
      engineRef.current?.updateLayer(id, patch, {
        recordHistory: options?.recordHistory,
        beforeOverride,
      });
    };

    const handleMergeDown = (id: number) => {
      const merged = engineRef.current?.mergeLayerDown(id);
      if (merged) {
        dirtySnapshotLayersRef.current.delete(merged.sourceId);
        showToast('รวมเลเยอร์แล้ว (กด Undo แยกกลับได้!)');
      }
    };

    const handleChangeBackground = (hex: string) => {
      engineRef.current?.setBackgroundColor(hex);
    };

    // Keyboard shortcuts (e.code for Thai/English + Spring-loaded E/I/H/V hold + Tab Zen Mode)
    useEffect(() => {
      const isTypingTarget = (target: EventTarget | null) => {
        const el = target as HTMLElement | null;
        return (
          el !== null &&
          (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
        );
      };

      const onKeyDown = (e: KeyboardEvent) => {
        if (isTypingTarget(e.target)) return;
        if (e.code === 'Space') {
          e.preventDefault();
          setSpacePanning(true);
          return;
        }
        const action = resolveToolShortcut(e);
        if (!action) return;
        e.preventDefault();

        if (e.repeat && action.type === 'tool') return;

        switch (action.type) {
          case 'tool': {
            const isSpringKey =
              e.code === 'KeyE' || e.code === 'KeyI' || e.code === 'KeyH' || e.code === 'KeyV';
            if (isSpringKey && toolRef.current !== action.tool) {
              springHoldRef.current = {
                code: e.code,
                prevTool: toolRef.current,
                downAt: Date.now(),
              };
            }
            setTool(action.tool);
            break;
          }
          case 'swap_colors':
            handleSwapColors();
            break;
          case 'size':
            setSize((s) => stepBrushSize(s, action.dir));
            break;
          case 'undo':
            handleUndo();
            break;
          case 'redo':
            handleRedo();
            break;
          case 'zoom_in':
            handleZoomBy(1.2);
            break;
          case 'zoom_out':
            handleZoomBy(1 / 1.2);
            break;
          case 'zoom_reset':
            handleZoomReset();
            break;
          case 'flip_horizontal':
            handleToggleMirror();
            break;
          case 'toggle_zen':
            setZenMode((z) => !z);
            break;
          case 'toggle_help':
            setShortcutsOpen((v) => !v);
            break;
          case 'escape':
            setConfirmClearOpen(false);
            setShortcutsOpen(false);
            setMobilePopover('none');
            if (zenMode) setZenMode(false);
            break;
        }
      };

      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          setSpacePanning(false);
        }
        const sh = springHoldRef.current;
        if (sh && sh.code === e.code) {
          springHoldRef.current = null;
          if (Date.now() - sh.downAt >= SPRING_HOLD_MS) {
            setTool(sh.prevTool);
          }
        }
      };

      const onWindowBlur = () => {
        setSpacePanning(false);
        springHoldRef.current = null;
      };

      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onWindowBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onWindowBlur);
      };
    }, [handleRedo, handleSwapColors, handleToggleMirror, handleUndo, handleZoomBy, handleZoomReset, zenMode]);

    const canvasCursorClass =
      spacePanning || tool === 'pan'
        ? 'cursor-grab active:cursor-grabbing'
        : tool === 'move'
          ? 'cursor-move'
          : tool === 'brush' || tool === 'eraser'
            ? 'cursor-none'
            : 'cursor-crosshair';

    const opacityPct = Math.round(opacity * 100);
    const isExtraToolActive =
      tool === 'shape' || tool === 'move' || tool === 'eyedropper' || tool === 'pan';

    useEffect(() => {
      if (tool === 'shape' || tool === 'move' || tool === 'eyedropper' || tool === 'pan') {
        setLastExtraTool(tool);
      }
    }, [tool]);

    const handleMobileToolTap = (target: 'brush' | 'eraser' | 'fill') => {
      if (tool === target) {
        setMobilePopover((p) => (p === target ? 'none' : target));
      } else {
        setTool(target);
        setMobilePopover('none');
      }
    };

    const handleMobileExtraTap = () => {
      if (!lastExtraTool) {
        setMobilePopover((p) => (p === 'more' ? 'none' : 'more'));
        return;
      }
      if (tool === lastExtraTool) {
        setMobilePopover((p) => (p === 'more' ? 'none' : 'more'));
      } else {
        setTool(lastExtraTool);
        setMobilePopover('none');
      }
    };

    const displayExtraTool = isExtraToolActive ? tool : lastExtraTool;

    const extraToolLabel =
      displayExtraTool === 'shape'
        ? 'รูปทรง'
        : displayExtraTool === 'move'
          ? 'ขยับ'
          : displayExtraTool === 'eyedropper'
            ? 'ดูดสี'
            : displayExtraTool === 'pan'
              ? 'เลื่อน'
              : 'เพิ่ม';

    const ExtraToolIcon =
      displayExtraTool === 'shape'
        ? IconShape
        : displayExtraTool === 'move'
          ? IconMove
          : displayExtraTool === 'eyedropper'
            ? IconEyedropper
            : displayExtraTool === 'pan'
              ? IconHand
              : IconMoreGrid;

    const activeLayerNumber = Math.max(
      1,
      layers.findIndex((l) => l.id === activeLayerId) + 1
    );

    const layersPanelProps = {
      layers,
      activeLayerId,
      backgroundColor,
      primaryColor,
      onSelectLayer: (id: number) => engineRef.current?.setActiveLayer(id),
      onAddLayer: handleAddLayer,
      onDuplicateLayer: handleDuplicateLayer,
      onDeleteLayer: handleDeleteLayer,
      onMoveLayer: handleMoveLayer,
      onReorderLayers: handleReorderLayers,
      onUpdateLayer: handleUpdateLayer,
      onMergeDown: handleMergeDown,
      onChangeBackground: handleChangeBackground,
    };

    const brushSettingsProps = {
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
      color: primaryColor,
      zoomPct,
      onChangeBrush: setBrush,
      onChangeEraserMode: setEraserMode,
      onChangeShapeKind: setShapeKind,
      onChangeShapeFilled: setShapeFilled,
      onChangeFillTolerance: setFillTolerance,
      onChangeFillSampleAllLayers: setFillSampleAllLayers,
      onChangeSize: setSize,
      onChangeOpacity: setOpacity,
      onChangeStabilizer: setStabilizer,
      onZoomIn: () => handleZoomBy(1.25),
      onZoomOut: () => handleZoomBy(1 / 1.25),
      onZoomReset: handleZoomReset,
    };

    return (
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#3a3835] relative">
        {/* Direct-DOM brush size preview ring (desktop) */}
        <div
          ref={cursorRingRef}
          className="pointer-events-none fixed left-0 top-0 z-40 rounded-full border border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.65)] transition-opacity duration-75"
          style={{ opacity: 0, width: 8, height: 8 }}
        />

        {/* Slim single-row MOBILE Top Bar (hidden in Zen Mode & on Desktop) */}
        {!zenMode && (
          <header className="lg:hidden shrink-0 h-11 flex items-center justify-between gap-1 px-2 bg-[#262422] border-b border-stone-700 text-stone-100">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                aria-label="เมนูห้อง"
                onClick={() => setMobilePopover((p) => (p === 'menu' ? 'none' : 'menu'))}
                className="shrink-0 h-8 w-8 rounded-lg bg-stone-800 flex items-center justify-center text-stone-100 cursor-pointer"
              >
                <IconMenu size={17} />
              </button>
              <button
                type="button"
                onClick={() => setMobilePopover((p) => (p === 'topic' ? 'none' : 'topic'))}
                className="truncate text-left text-xs font-semibold text-amber-200 min-w-0 flex-1 cursor-pointer"
              >
                {topic || (isHost ? 'แตะตั้งหัวข้อ...' : 'วาดรูปชิล ๆ')}
              </button>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="ย้อนกลับ"
                disabled={!history.canUndo}
                onClick={handleUndo}
                className="h-8 w-8 rounded-lg bg-stone-800 flex items-center justify-center text-stone-100 disabled:opacity-30 cursor-pointer"
              >
                <IconUndo size={16} />
              </button>
              <button
                type="button"
                aria-label="ทำซ้ำ"
                disabled={!history.canRedo}
                onClick={handleRedo}
                className="h-8 w-8 rounded-lg bg-stone-800 flex items-center justify-center text-stone-100 disabled:opacity-30 cursor-pointer"
              >
                <IconRedo size={16} />
              </button>
              <button
                type="button"
                aria-label="ดูอีกฝั่ง"
                onClick={() => onSetPeek(!isPeeking)}
                className={`h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer ${
                  isPeeking ? 'bg-teal-600 text-white' : 'bg-stone-800 text-stone-200'
                }`}
              >
                <IconEye size={16} />
              </button>
              <button
                type="button"
                aria-label="ซ่อนแผง"
                title="ซ่อนแผงเครื่องมือ"
                onClick={() => {
                  setMobilePopover('none');
                  setZenMode(true);
                }}
                className="h-8 w-8 rounded-lg bg-stone-800 flex items-center justify-center text-stone-100 cursor-pointer"
              >
                <IconPanelHide size={16} />
              </button>
              <button
                type="button"
                aria-label={isBrowserFullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ'}
                title={isBrowserFullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ (ซ่อนแถบ URL)'}
                onClick={() => void handleToggleBrowserFullscreen()}
                className={`h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer ${
                  isBrowserFullscreen ? 'bg-teal-600 text-white' : 'bg-stone-800 text-stone-100'
                }`}
              >
                {isBrowserFullscreen ? <IconExitFullscreen size={16} /> : <IconFullscreen size={16} />}
              </button>
            </div>
          </header>
        )}

        {/* Main 3-column workspace */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Desktop Left Icon Rail (56px, hidden in Zen Mode) */}
          {!zenMode && (
            <aside className="hidden lg:flex w-14 shrink-0 flex-col items-center gap-1 border-r border-stone-700 bg-[#2d2b29] py-2 px-1 overflow-y-auto">
              {DESKTOP_TOOLS.map(({ id, label, key, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTool(id)}
                  title={`${label} (${key})`}
                  className={`w-10 h-10 rounded-xl flex flex-col items-center justify-center transition cursor-pointer ${
                    tool === id
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'text-stone-300 hover:bg-stone-700/80 hover:text-white'
                  }`}
                >
                  <Icon size={17} />
                  <span className="text-[8px] font-mono leading-none mt-0.5 opacity-80">{key}</span>
                </button>
              ))}

              <div className="w-8 h-px bg-stone-700 my-1" />

              {/* Primary / Secondary Swatch Swap */}
              <button
                type="button"
                onClick={handleSwapColors}
                title="สลับสีหลัก/รอง (X)"
                className="relative h-9 w-9 cursor-pointer mb-0.5"
              >
                <span
                  className="absolute bottom-0.5 right-0.5 h-5 w-5 rounded border border-stone-300/80"
                  style={{ backgroundColor: secondaryColor }}
                />
                <span
                  className="absolute top-0.5 left-0.5 h-5 w-5 rounded border-2 border-white shadow"
                  style={{ backgroundColor: primaryColor }}
                />
              </button>

              <button
                type="button"
                onClick={handleToggleMirror}
                title="พลิกกระจกซ้าย-ขวา (M)"
                className={`w-10 h-9 rounded-xl flex items-center justify-center transition cursor-pointer ${
                  mirrored
                    ? 'bg-teal-600 text-white'
                    : 'text-stone-300 hover:bg-stone-700/80 hover:text-white'
                }`}
              >
                <IconFlipH size={17} />
              </button>

              <div className="w-8 h-px bg-stone-700 my-1" />

              <button
                type="button"
                onClick={handleUndo}
                disabled={!history.canUndo}
                title="ย้อนกลับ (Ctrl+Z)"
                className="w-10 h-9 rounded-xl flex items-center justify-center text-stone-200 hover:bg-stone-700 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <IconUndo size={17} />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={!history.canRedo}
                title="ทำซ้ำ (Ctrl+Y / Ctrl+Shift+Z)"
                className="w-10 h-9 rounded-xl flex items-center justify-center text-stone-200 hover:bg-stone-700 disabled:opacity-30 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <IconRedo size={17} />
              </button>

              <button
                type="button"
                onClick={() => void handleExportPNG()}
                title="บันทึกภาพ PNG"
                className="mt-auto w-10 h-10 rounded-xl bg-teal-700 flex flex-col items-center justify-center text-white hover:bg-teal-600 transition cursor-pointer"
              >
                <IconDownload size={15} />
                <span className="text-[8px] font-bold mt-0.5">PNG</span>
              </button>
            </aside>
          )}

          {/* Center Paper Stage */}
          <main className="relative flex-1 min-w-0 min-h-0 flex flex-col">
            {/* Compact desktop info strip */}
            {!zenMode && (
              <div className="hidden lg:flex shrink-0 items-center justify-center gap-3 pt-1.5 px-3 text-[11px] text-stone-300">
                <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-semibold text-white">
                  {role === 'drawer1' ? 'ผู้วาด 1' : 'ผู้วาด 2'} ({drawerName})
                </span>
                <span>
                  อีกฝั่ง:{' '}
                  {otherDrawer ? (
                    <b className={otherDrawer.connected ? 'text-emerald-300' : 'text-amber-300'}>
                      {otherDrawer.name} ({otherDrawer.connected ? 'ออนไลน์' : 'กำลังต่อกลับ'})
                    </b>
                  ) : (
                    <span className="text-stone-400">ยังไม่มีผู้วาด</span>
                  )}
                </span>
                {mirrored && (
                  <span className="rounded-full bg-teal-600/30 border border-teal-400/50 px-2 py-0.5 text-teal-200 font-semibold">
                    กระจกเงา (M)
                  </span>
                )}
                {stylusOnly && (
                  <span className="rounded-full bg-amber-600/30 border border-amber-400/50 px-2 py-0.5 text-amber-200 font-semibold">
                    โหมดปากกา
                  </span>
                )}
                {fillBusy && (
                  <span className="rounded-full bg-amber-500/25 border border-amber-400/50 px-2.5 py-0.5 font-semibold text-amber-200 animate-pulse">
                    กำลังเทสี...
                  </span>
                )}
              </div>
            )}

            {/* Zen mode floating exit + undo/redo pill */}
            {zenMode && (
              <div className="fixed top-3 right-3 z-40 flex items-center gap-1 rounded-full border border-white/20 bg-stone-900/80 px-2 py-1 shadow-xl backdrop-blur-xs">
                <button
                  type="button"
                  disabled={!history.canUndo}
                  onClick={handleUndo}
                  className="h-8 w-8 rounded-full flex items-center justify-center text-white disabled:opacity-30 cursor-pointer"
                >
                  <IconUndo size={15} />
                </button>
                <button
                  type="button"
                  disabled={!history.canRedo}
                  onClick={handleRedo}
                  className="h-8 w-8 rounded-full flex items-center justify-center text-white disabled:opacity-30 cursor-pointer"
                >
                  <IconRedo size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setZenMode(false)}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-600 px-3 py-1 text-xs font-bold text-white cursor-pointer"
                >
                  <IconMinimize size={13} />
                  แสดงแผง
                </button>
                <button
                  type="button"
                  aria-label={isBrowserFullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ'}
                  title={isBrowserFullscreen ? 'ออกจากเต็มจอ' : 'เต็มจอ (ซ่อนแถบ URL)'}
                  onClick={() => void handleToggleBrowserFullscreen()}
                  className={`h-8 w-8 rounded-full flex items-center justify-center text-white cursor-pointer ${
                    isBrowserFullscreen ? 'bg-teal-600' : 'bg-stone-700/80'
                  }`}
                >
                  {isBrowserFullscreen ? <IconExitFullscreen size={15} /> : <IconFullscreen size={15} />}
                </button>
              </div>
            )}

            {/* Floating reset zoom pill */}
            {isViewportModified && !zenMode && (
              <button
                type="button"
                onClick={handleZoomReset}
                className="absolute top-2 lg:top-8 right-2 z-20 rounded-full border border-stone-500 bg-stone-900/85 px-2.5 py-1 text-[11px] font-semibold text-amber-200 shadow-lg hover:bg-stone-800 cursor-pointer"
              >
                {zoomPct}% · รีเซ็ต
              </button>
            )}

            {/* Non-blocking gesture / undo toast */}
            {toast && (
              <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 rounded-full border border-white/15 bg-stone-900/85 px-3.5 py-1 text-xs font-semibold text-amber-200 shadow-lg backdrop-blur-xs">
                {toast}
              </div>
            )}

            <div
              ref={stageAreaRef}
              onClick={() => {
                if (mobilePopover !== 'none') setMobilePopover('none');
              }}
              className="flex-1 min-h-0 w-full flex items-center justify-center overflow-hidden"
            >
              <canvas
                ref={canvasRef}
                width={CANVAS_WIDTH}
                height={CANVAS_HEIGHT}
                style={{
                  width: `${fitSize.w}px`,
                  height: `${fitSize.h}px`,
                  transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0) scale(${
                    mirrored ? -viewport.zoom : viewport.zoom
                  }, ${viewport.zoom})`,
                  transformOrigin: 'center center',
                }}
                className={`touch-canvas paper-shadow bg-white rounded-[2px] ${canvasCursorClass}`}
              />
            </div>
          </main>

          {/* Desktop Non-Scrolling Split Right Dock (Layers ALWAYS visible!) */}
          {!zenMode && (
            <aside className="hidden lg:flex w-80 shrink-0 flex-col gap-2 border-l border-stone-700 bg-[#262422] p-2.5 overflow-hidden">
              {/* Quick Size & Opacity sliders always pinned on top */}
              <div className="shrink-0 rounded-xl border border-stone-600/80 bg-[#2f2d2a] px-3 py-2 space-y-1.5">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-10 text-stone-300 font-semibold">ขนาด</span>
                  <input
                    type="range"
                    min={1}
                    max={200}
                    value={size}
                    onChange={(e) => setSize(Number(e.target.value))}
                    className="flex-1 h-1.5 cursor-pointer accent-amber-500"
                  />
                  <span className="w-11 text-right font-mono text-stone-200">{size} px</span>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="w-10 text-stone-300 font-semibold">ทึบ</span>
                  <input
                    type="range"
                    min={1}
                    max={100}
                    value={opacityPct}
                    onChange={(e) => setOpacity(Number(e.target.value) / 100)}
                    className="flex-1 h-1.5 cursor-pointer accent-teal-500"
                  />
                  <span className="w-11 text-right font-mono text-stone-200">{opacityPct}%</span>
                </div>
              </div>

              {/* Compact Tab Switcher: Color vs Tool Settings */}
              <div className="shrink-0 grid grid-cols-2 gap-1 rounded-xl bg-stone-900/80 p-1 border border-stone-700">
                <button
                  type="button"
                  onClick={() => setDesktopRightTab('color')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-1 text-xs font-bold transition cursor-pointer ${
                    desktopRightTab === 'color'
                      ? 'bg-[#2f2d2a] text-white shadow'
                      : 'text-stone-400 hover:text-stone-200'
                  }`}
                >
                  <span
                    className="h-3 w-3 rounded-full border border-white/70"
                    style={{ backgroundColor: primaryColor }}
                  />
                  ถาดสี
                </button>
                <button
                  type="button"
                  onClick={() => setDesktopRightTab('tool')}
                  className={`rounded-lg py-1 text-xs font-bold transition cursor-pointer ${
                    desktopRightTab === 'tool'
                      ? 'bg-[#2f2d2a] text-white shadow'
                      : 'text-stone-400 hover:text-stone-200'
                  }`}
                >
                  ตั้งค่าเครื่องมือ
                </button>
              </div>

              {/* Upper panel content (bounded height so Layers stays visible!) */}
              <div className="shrink-0 max-h-[44%] overflow-y-auto pr-0.5">
                {desktopRightTab === 'color' ? (
                  <ColorPickerPanel
                    primaryColor={primaryColor}
                    secondaryColor={secondaryColor}
                    recentColors={recentColors}
                    onChangePrimary={setPrimaryColor}
                    onSwapColors={handleSwapColors}
                  />
                ) : (
                  <BrushSettingsPanel {...brushSettingsProps} />
                )}
              </div>

              {/* Lower ALWAYS-VISIBLE Layers Panel */}
              <LayersPanel {...layersPanelProps} fillHeight />
            </aside>
          )}
        </div>

        {/* Desktop Bottom Status Bar */}
        {!zenMode && (
          <footer className="hidden lg:flex shrink-0 items-center justify-between gap-3 border-t border-stone-700 bg-[#2d2b29] px-4 py-1 text-[11px] text-stone-300">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg bg-stone-800 px-1 py-0.5 border border-stone-700">
                <button
                  type="button"
                  onClick={() => handleZoomBy(1 / 1.25)}
                  className="px-1.5 font-bold hover:text-amber-300 cursor-pointer"
                  title="ซูมออก (-)"
                >
                  −
                </button>
                <span className="w-11 text-center font-mono text-stone-100">{zoomPct}%</span>
                <button
                  type="button"
                  onClick={() => handleZoomBy(1.25)}
                  className="px-1.5 font-bold hover:text-amber-300 cursor-pointer"
                  title="ซูมเข้า (+)"
                >
                  +
                </button>
              </div>
              <button
                type="button"
                onClick={handleZoomReset}
                className="rounded-lg bg-stone-800 border border-stone-700 px-2.5 py-0.5 font-semibold hover:bg-stone-700 cursor-pointer"
              >
                พอดีจอ (0)
              </button>
              <button
                type="button"
                onClick={handleToggleMirror}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 font-semibold cursor-pointer ${
                  mirrored
                    ? 'border-teal-400 bg-teal-600/30 text-teal-100'
                    : 'border-stone-700 bg-stone-800 hover:bg-stone-700'
                }`}
              >
                <IconFlipH size={12} />
                พลิกกระจก (M)
              </button>
              <span className="font-mono text-stone-400">
                {CANVAS_WIDTH} × {CANVAS_HEIGHT} px
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-stone-400">
                Undo {history.undoCount} / Redo {history.redoCount}
              </span>
              <button
                type="button"
                onClick={() => setZenMode(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-stone-800 border border-stone-700 px-2.5 py-0.5 font-semibold hover:bg-stone-700 cursor-pointer"
              >
                <IconMaximize size={12} />
                ซ่อนแผง (Tab)
              </button>
              <button
                type="button"
                onClick={() => setShortcutsOpen(true)}
                className="rounded-lg bg-stone-800 border border-stone-700 px-2.5 py-0.5 font-semibold hover:bg-stone-700 cursor-pointer"
              >
                คีย์ลัด (?)
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-0.5 font-semibold text-rose-200 hover:bg-rose-900/50 cursor-pointer"
              >
                ล้างเลเยอร์
              </button>
            </div>
          </footer>
        )}

        {/* Mobile responsive sliders: docked 2-row horizontal strip in portrait, left vertical edge in landscape */}
        {!zenMode && (
          <div className="lg:hidden shrink-0">
            <MobileEdgeSliders
              size={size}
              opacity={opacity}
              color={primaryColor}
              primaryColor={primaryColor}
              secondaryColor={secondaryColor}
              canvasScale={scaleRef.current}
              isEraser={tool === 'eraser'}
              onChangeSize={setSize}
              onChangeOpacity={setOpacity}
              onSwapColors={handleSwapColors}
            />
          </div>
        )}

        {/* Fixed 6-Button MOBILE Bottom Toolbar (ibis Paint X inspired, ZERO horizontal scroll!) */}
        {!zenMode && (
          <nav className="lg:hidden shrink-0 grid grid-cols-6 gap-1 border-t border-stone-700 bg-[#262422] px-1 py-1.5">
            <button
              type="button"
              onClick={() => handleMobileToolTap('brush')}
              className={`flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                tool === 'brush' ? 'bg-amber-600 text-white' : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <IconBrush size={17} />
              <span className="text-[10px] font-bold mt-0.5 leading-tight">พู่กัน</span>
            </button>

            <button
              type="button"
              onClick={() => handleMobileToolTap('eraser')}
              className={`flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                tool === 'eraser' ? 'bg-amber-600 text-white' : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <IconEraser size={17} />
              <span className="text-[10px] font-bold mt-0.5 leading-tight">ยางลบ</span>
            </button>

            <button
              type="button"
              onClick={() => handleMobileToolTap('fill')}
              className={`flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                tool === 'fill' ? 'bg-amber-600 text-white' : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <IconFill size={17} />
              <span className="text-[10px] font-bold mt-0.5 leading-tight">ถังสี</span>
            </button>

            <button
              type="button"
              aria-label="เลือกสี"
              onClick={() => setMobilePopover((p) => (p === 'color' ? 'none' : 'color'))}
              className={`flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                mobilePopover === 'color' ? 'bg-stone-600 text-white' : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <span
                className="h-[17px] w-[17px] rounded-full border-2 border-white shadow-sm"
                style={{ backgroundColor: primaryColor }}
              />
              <span className="text-[10px] font-bold mt-0.5 leading-tight">สี</span>
            </button>

            <button
              type="button"
              aria-label="เลเยอร์"
              title={`กำลังเลือกเลเยอร์ที่ ${activeLayerNumber} จาก ${layers.length}`}
              onClick={() => setMobilePopover((p) => (p === 'layers' ? 'none' : 'layers'))}
              className={`flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                mobilePopover === 'layers' ? 'bg-amber-600 text-white' : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <span className="relative inline-flex items-center justify-center">
                <IconLayers size={17} />
                <span className="absolute -top-1.5 -right-2.5 rounded-full bg-amber-500 px-1 text-[9px] font-bold text-stone-950 leading-tight">
                  {activeLayerNumber}
                </span>
              </span>
              <span className="text-[10px] font-bold mt-0.5 leading-tight">เลเยอร์</span>
            </button>

            <button
              type="button"
              aria-label={extraToolLabel}
              title={
                lastExtraTool
                  ? `${extraToolLabel} (แตะซ้ำเพื่อเปลี่ยนเครื่องมือเสริม)`
                  : 'เครื่องมือเพิ่มเติม'
              }
              onClick={handleMobileExtraTap}
              className={`relative flex flex-col items-center justify-center rounded-xl py-1.5 transition cursor-pointer ${
                isExtraToolActive || mobilePopover === 'more'
                  ? 'bg-teal-700 text-white'
                  : 'bg-stone-800/80 text-stone-300'
              }`}
            >
              <ExtraToolIcon size={17} />
              <span className="text-[10px] font-bold mt-0.5 leading-tight">{extraToolLabel}</span>
              {lastExtraTool !== null && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute bottom-1 right-1 h-0 w-0 border-t-[5px] border-t-transparent border-r-[5px] ${
                    isExtraToolActive || mobilePopover === 'more'
                      ? 'border-r-white/85'
                      : 'border-r-stone-400/85'
                  }`}
                />
              )}
            </button>
          </nav>
        )}

        {/* MOBILE Contextual Popovers */}
        {mobilePopover !== 'none' && !zenMode && (
          <div className="lg:hidden fixed inset-x-2 bottom-[126px] landscape:bottom-[64px] z-40 max-h-[58vh] landscape:max-h-[68vh] overflow-y-auto rounded-2xl border border-stone-600 bg-[#262422]/98 p-3 shadow-2xl backdrop-blur-sm">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold text-stone-200">
                {mobilePopover === 'menu'
                  ? `เมนูห้อง (${roomCode})`
                  : mobilePopover === 'topic'
                    ? 'หัวข้อวาดรูป'
                    : mobilePopover === 'color'
                      ? 'ถาดสี'
                      : mobilePopover === 'layers'
                        ? 'จัดการเลเยอร์'
                        : mobilePopover === 'more'
                          ? 'เครื่องมือเพิ่มเติม'
                          : 'ตั้งค่าเครื่องมือ'}
              </span>
              <button
                type="button"
                onClick={() => setMobilePopover('none')}
                className="rounded-lg bg-stone-700 px-2.5 py-1 text-xs font-semibold text-stone-200 cursor-pointer"
              >
                ปิด
              </button>
            </div>

            {mobilePopover === 'color' && (
              <ColorPickerPanel
                primaryColor={primaryColor}
                secondaryColor={secondaryColor}
                recentColors={recentColors}
                onChangePrimary={setPrimaryColor}
                onSwapColors={handleSwapColors}
              />
            )}

            {mobilePopover === 'layers' && <LayersPanel {...layersPanelProps} />}

            {(mobilePopover === 'brush' || mobilePopover === 'eraser' || mobilePopover === 'fill') && (
              <BrushSettingsPanel {...brushSettingsProps} />
            )}

            {mobilePopover === 'topic' && (
              <TopicBar topic={topic} isHost={isHost} onSaveTopic={onSetTopic} />
            )}

            {mobilePopover === 'more' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'shape', label: 'รูปทรง (เส้น/สี่เหลี่ยม/วงกลม)', Icon: IconShape },
                      { id: 'move', label: 'ขยับภาพในเลเยอร์', Icon: IconMove },
                      { id: 'eyedropper', label: 'ดูดสีจากภาพ', Icon: IconEyedropper },
                      { id: 'pan', label: 'เลื่อนกระดาษ', Icon: IconHand },
                    ] as const
                  ).map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setLastExtraTool(id);
                        setTool(id);
                        if (id !== 'shape') {
                          setMobilePopover('none');
                        }
                      }}
                      className={`flex items-center gap-2 rounded-xl border p-2.5 text-left text-xs font-bold cursor-pointer ${
                        tool === id
                          ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                          : 'border-stone-600 bg-stone-800/70 text-stone-200'
                      }`}
                    >
                      <Icon size={17} />
                      <span className="leading-tight">{label}</span>
                    </button>
                  ))}
                </div>
                {isExtraToolActive && <BrushSettingsPanel {...brushSettingsProps} />}
              </div>
            )}

            {mobilePopover === 'menu' && (
              <div className="space-y-2 text-xs text-stone-200">
                <div className="flex items-center justify-between rounded-xl bg-stone-800/70 p-2.5">
                  <span>
                    ผู้วาด: <b>{drawerName}</b> · ผู้ชม {spectatorCount} คน
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    className="rounded-lg bg-stone-700 px-2.5 py-1 font-semibold text-amber-200 cursor-pointer"
                  >
                    {copiedLink ? 'คัดลอกแล้ว!' : 'คัดลอกลิงก์'}
                  </button>
                </div>

                <RoomCapacityControl
                  currentCount={participantCount}
                  maxParticipants={maxParticipants}
                  isHost={isHost}
                  dark
                  onChange={onSetMaxParticipants}
                />

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      handleToggleMirror();
                      setMobilePopover('none');
                    }}
                    className={`flex items-center justify-center gap-1.5 rounded-xl border py-2.5 font-semibold cursor-pointer ${
                      mirrored
                        ? 'border-teal-400 bg-teal-600/30 text-teal-100'
                        : 'border-stone-600 bg-stone-800'
                    }`}
                  >
                    <IconFlipH size={15} />
                    พลิกกระจก
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      void handleExportPNG();
                      setMobilePopover('none');
                    }}
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-teal-700 py-2.5 font-bold text-white cursor-pointer"
                  >
                    <IconDownload size={15} />
                    บันทึก PNG
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setStylusOnly((v) => !v);
                      showToast(!stylusOnly ? 'เปิดโหมดปากกาอย่างเดียว' : 'ปิดโหมดปากกาอย่างเดียว');
                    }}
                    className={`rounded-xl border py-2.5 px-2 font-semibold cursor-pointer ${
                      stylusOnly
                        ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                        : 'border-stone-600 bg-stone-800'
                    }`}
                  >
                    ปากกาเท่านั้น: {stylusOnly ? 'เปิด' : 'ปิด'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setLongPressEyedropper((v) => !v);
                    }}
                    className={`rounded-xl border py-2.5 px-2 font-semibold cursor-pointer ${
                      longPressEyedropper
                        ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                        : 'border-stone-600 bg-stone-800'
                    }`}
                  >
                    แตะค้างดูดสี: {longPressEyedropper ? 'เปิด' : 'ปิด'}
                  </button>

                  <button
                    type="button"
                    onClick={onToggleTheme}
                    className="rounded-xl border border-stone-600 bg-stone-800 py-2.5 font-semibold cursor-pointer"
                  >
                    ธีม: {theme === 'dark' ? 'มืด' : 'สว่าง'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMobilePopover('none');
                      setShortcutsOpen(true);
                    }}
                    className="rounded-xl border border-stone-600 bg-stone-800 py-2.5 font-semibold cursor-pointer"
                  >
                    ท่าทาง & คีย์ลัด
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMobilePopover('none');
                      setConfirmClearOpen(true);
                    }}
                    className="rounded-xl border border-rose-500/40 bg-rose-950/50 py-2.5 font-semibold text-rose-200 cursor-pointer"
                  >
                    ล้างเลเยอร์นี้
                  </button>

                  <button
                    type="button"
                    onClick={handleZoomReset}
                    className="rounded-xl border border-stone-600 bg-stone-800 py-2.5 font-semibold cursor-pointer"
                  >
                    รีเซ็ตซูม ({zoomPct}%)
                  </button>
                </div>

                <div className="pt-2 border-t border-stone-700 flex gap-2">
                  {isHost && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobilePopover('none');
                        onReturnToLobby();
                      }}
                      className="flex-1 rounded-xl bg-amber-600 py-2.5 font-bold text-white cursor-pointer"
                    >
                      กลับห้องรอ
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobilePopover('none');
                      onLeaveRoom();
                    }}
                    className="flex-1 rounded-xl border border-rose-400/60 bg-rose-900/40 py-2.5 font-bold text-rose-100 cursor-pointer"
                  >
                    ออกจากห้อง
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Shortcuts Modal */}
        <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

        {/* Confirm Clear Layer Modal */}
        {confirmClearOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/65 px-4">
            <div className="w-full max-w-sm rounded-2xl border border-stone-600 bg-[#2d2b29] p-5 text-stone-100 shadow-2xl">
              <h4 className="text-base font-bold">ต้องการล้างเลเยอร์ปัจจุบันใช่ไหม?</h4>
              <p className="mt-1.5 text-sm text-stone-300">
                เส้นที่วาดบนเลเยอร์ที่กำลังเลือกจะถูกล้างออกทั้งหมด (ไม่กระทบเลเยอร์อื่น และกด{' '}
                <b>Undo / แตะ 2 นิ้ว</b> ย้อนกลับได้)
              </p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmClearOpen(false)}
                  className="rounded-xl border border-stone-500 px-4 py-2 text-sm font-semibold text-stone-200 hover:bg-stone-700 cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  onClick={handleConfirmClear}
                  className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700 cursor-pointer"
                >
                  ล้างเลย
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);
