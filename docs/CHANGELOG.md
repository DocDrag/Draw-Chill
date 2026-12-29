> **English** | [ภาษาไทย](CHANGELOG.th.md)

# CHANGELOG.md — Project Changelog

Summary of notable milestones and changes by phase/date.

---

## [Mobile UX, 50 Layers & Reliability] — 2026-12-29
- **Mobile Portrait/Landscape Ergonomics (`MobileEdgeSliders.tsx`, `DrawerWorkspace.tsx`):**
  - **Portrait:** Docked full-width 2-row horizontal `Size` / `Opacity` sliders directly above the bottom bar (ibis Paint X style) with zero overlap on the `4:5` canvas.
  - **Landscape:** Preserved left-edge vertical sliders with the quick color-swap button, trimmed height (`h-20`), and centered within the header-to-footer safe gap so labels never collide with `≡` or bottom tools. Guarded with `max-lg:landscape:flex` + `lg:hidden` wrapper so mobile sliders never appear on desktop.
  - **6-Button Mobile Bottom Bar:** `พู่กัน · ยางลบ · ถังสี · สี · เลเยอร์ · เพิ่ม` (moved `สี` and `เลเยอร์` to the bottom bar; moved `Fullscreen` to the top bar).
  - **Active-Layer Badge:** Layers button badge now displays the active layer's 1-based position from bottom to top instead of total count.
  - **Sticky Extra-Tool Slot:** Slot 6 remembers the last selected extra tool (`รูปทรง / ขยับ / ดูดสี / เลื่อน`) with a corner sub-tool triangle — tap once to switch back, tap twice to open the picker.
  - **Separate Hide-Panels & Fullscreen API (`Icons.tsx`, `DrawerWorkspace.tsx`):** Top bar now provides independent **Hide Panels** (Zen mode) and **Browser Fullscreen** (`requestFullscreen()` to hide URL bar on Android/desktop, with helpful iPhone Home Screen tip toast).
- **50-Layer Capacity (`protocol.ts`, `protocol.go`, `canvas_sync.go`, `canvas_sync_test.go`, `PROTOCOL.md`):** Raised max layers per canvas from `10` to `50`.
- **Reliability & Port Safety (`server/main.go`, `server/main_test.go`, `client/index.html`, `wsClient.ts`, `HomeView.tsx`):**
  - Dual-stack listener (`:<port>`), loopback conflict detection on both `127.0.0.1` and `[::1]`, and auto-fallback across `8080–8090` when default `PORT` is unset.
  - Early Service Worker / CacheStorage cleanup script + `/sw.js` & `/service-worker.js` kill-switch + inline SVG data-URI favicon.
  - `newSPAHandler` returns `404` (`Cache-Control: no-store`) for missing `api/`, `assets/`, `_app/`, or extensioned asset files instead of `200 text/html`.
  - Clear `reconnecting` status label on failed initial WebSocket attempts and removed developer jargon (`Phase 1–5`) from the Home page footer.
- **Room Limits, TTL & Anti-Spam (`server/protocol.go`, `server/room.go`, `server/client.go`, `server/main.go`, `RoomCapacityControl.tsx`, `LobbyView.tsx`, `StageShellView.tsx`, `DrawerWorkspace.tsx`):**
  - Added server-wide `MAX_ROOMS` env limit (default `5`, `0` = unlimited), per-client `create_room` cooldown (`3s`), and `EMPTY_ROOM_TTL_MIN` env (default `2` min, swept every `30s`) which also sets disconnected drawer reconnect grace (`DrawerGrace = EmptyRoomTTL`).
  - Added per-room `max_participants` (default `5`, Host editable anytime to `0` = unlimited or `2–100`) with `ROOM_FULL` / `SERVER_FULL` errors, safe lowering without kicking current members, and guaranteed `session_token` rejoin even when full.
  - Updated reconnect banner text in `StageShellView.tsx` to avoid hardcoding `60s` and documented env variables in `README.md` / `README.th.md`.
- **Bilingual Documentation:** Added complete English & Thai documentation pairs (`*.md` + `*.th.md`) across all docs.

## [UX Overhaul] — 2026-12-28 (Desktop/Mobile UI & Unified Command History)
- **Unified Command History (50 steps) (`client/src/canvas/engine.ts`):** Full Undo/Redo for strokes, erase, fill, shapes, clear, move layer, **Merge Down** (restores both original layers pixel-for-pixel), **Delete Layer**, add/duplicate/reorder layers, opacity/visibility/rename/Alpha Lock, and background color — all synced live to server and spectators.
- **New Productivity Tools:** **Alpha Lock**, **Duplicate Layer**, **Drag & Drop layer reorder** (`LayersPanel.tsx`), **Move Layer (`V`)**, **Flip Mirror (`M`)**, **Zen Mode (`Tab`)**, **Spring-loaded key hold** (`E/I/H/V`), and **`Shift + Alt + Drag`** live brush resize.
- **Desktop & Spectator UI (`DrawerWorkspace.tsx`, `SpectatorWorkspace.tsx`):** `56px` desktop icon rail + split right dock keeping Layers always visible; spectator zoom/pan + hide-controls toggle.

## [Phase 4 & 5] — 2026-12-28 (Tools, Shapes, Theme & Deployment)
- **Web Worker Flood Fill (`fill.ts`, `fill.worker.ts`):** Off-main-thread scanline flood fill with O(W×H) visited guard, tolerance (`0–100`), sample-all-layers toggle, and 1px anti-alias under-fill, synced via `0x11 LAYER_REPLACE`.
- **Eyedropper (`I` / `Alt`), Shapes (`line`/`rect`/`ellipse`, `Shift` constrain), Zoom/Pan & Multi-touch pinch**, **Shortcuts Modal (`?` / `F1`)**, **Light/Dark Theme**, 60s reconnect notice, leave-room confirmation, `beforeunload` guard.
- **Docker Ready:** Multi-stage `Dockerfile` + `.dockerignore`.
- **Unit Tests:** Expanded `client/src/canvas/canvas.test.ts` for flood fill, zoom math, and shortcut resolution.

## [Phase 3] — 2026-12-28 (Layers, Real-time Sync & Spectator View)
- **Backend (`server/canvas_sync.go`, `docs/PROTOCOL.md`):** Layer control messages (`layer_add` initially max 10, `layer_delete`, `layer_reorder`, `layer_update`, `layer_merge`, `set_background`), zero-copy binary relay (`0x01`–`0x03`), slot spoofing guard, hybrid `0x10 LAYER_SNAPSHOT` + post-snapshot stroke buffer + immediate `0x11 LAYER_REPLACE`, and `server/canvas_sync_test.go`.
- **Frontend (`client/src/`):** Multi-layer `CanvasEngine`, async `RemoteCanvasRenderer` (`createImageBitmap`), `LayersPanel.tsx`, `SpectatorWorkspace.tsx` (50/50 split, portrait prompt, focus toggle, side-by-side PNG export), and binary codec tests in `canvas.test.ts`.

## [Phase 2] — 2026-12-28 (Canvas Engine & Core Drawing Tools)
- **Pure-TS Canvas 2D Engine (`960 × 1200 px`):** 5 brush presets (`round`, `soft`, `pencil`, `marker`, `spray` with `mulberry32` seeded PRNG), 2 eraser modes (`hard`/`soft`), quadratic Bézier smoothing, stabilizer (`0–10`), Pointer Events + coalesced events + pen pressure, bounding-box Undo/Redo, and PNG export.
- **Drawer UI:** 2D SV color picker, Hue/RGB sliders, HEX copy, swap colors (`X`), recent/basic swatches, brush settings panel, layout-independent `e.code` shortcuts, direct-DOM cursor ring, responsive layout, and initial `canvas.test.ts`.

## [Phase 1] — 2026-12-28 (Core Server, Lobby MVP & Launcher)
- **Docs & Repo Setup:** Initial README, STANDARDS, PROTOCOL (v1), BUGLOG, and CHANGELOG.
- **Go Backend (`server/`):** `net/http` + `github.com/coder/websocket` + `//go:embed all:static`, in-memory rooms, 6-char codes, host transfer (5s grace), slot locking, synced 3-2-1 countdown, always-editable topic, late-join spectator, 60s `session_token` reconnect, slow-client channel isolation, room TTL cleanup, and `server/room_test.go`.
- **Frontend (`client/`):** React + TypeScript + Vite + Tailwind CSS v4 (Home, Lobby, StageShellView, LAN-safe invite copy).
- **Windows Launcher (`start.bat`):** Auto-detects Go/Node, installs/builds on first run, kills stale binary instances, supports `--rebuild`, `--no-browser`, and `PORT` env.
