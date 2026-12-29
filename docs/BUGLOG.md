> **English** | [ภาษาไทย](BUGLOG.th.md)

# BUGLOG.md — Notable Bugs & Regression Guards

Records **only hard-to-diagnose or high-regression-risk bugs** such as race conditions, cross-browser rendering issues, snapshot/stroke races, or LAN/mobile networking problems *(minor fixes stay in git history)*.

## Entry Template

```markdown
### [YYYY-MM-DD] Short bug title (Phase X)
- **Symptoms:** What happened and how to reproduce
- **Root Cause:** Underlying technical cause
- **Fix:** Files/functions changed
- **Regression Guard:** Automated test or rule added to STANDARDS.md
```

---

## Entries

### [2026-12-28] Stale Server Binary in RAM After Rebuild & Old Tabs Not Reloading (Phase 3)
- **Symptoms:** After rebuilding `server/drawserver.exe`, the app still served an older UI build or failed to sync strokes across tabs.
- **Root Cause:** On Windows, `go build -o drawserver.exe .` can overwrite the executable on disk while an older process still holds the previous embedded frontend in RAM on port `8080`. Without `Cache-Control: no-store` on `index.html`, reconnecting tabs also kept running old JS.
- **Fix:** Added a `hello` handshake carrying `build_id` (SHA-256 of `static/index.html`) on `/ws` and `/api/health` (`server/main.go`, `server/protocol.go`), auto-reload in `client/src/App.tsx` when `build_id` changes, `Cache-Control: no-cache, no-store, must-revalidate` on `index.html`, and terminating any running `drawserver.exe` in `start.bat` before launch.
- **Regression Guard:** Always restart via `start.bat` and verify `build_id` from `/api/health` in smoke tests.

### [2026-12-28] Spectator Canvas Not Updating in Background Tabs & Duplicate Tab Session Hijacking (Phase 3)
- **Symptoms:** When the spectator tab was unfocused or occluded, live strokes from drawers did not appear immediately; using browser "Duplicate Tab" caused both tabs to steal each other's session.
- **Root Cause:** `RemoteCanvasRenderer` (`client/src/canvas/spectator.ts`) waited exclusively for `requestAnimationFrame`, which Chromium throttles/pauses on background tabs. Browser "Duplicate Tab" clones `sessionStorage`, duplicating `session_token`.
- **Fix:** Updated `RemoteCanvasRenderer.scheduleRender` to draw dirty rects synchronously to `displayCtx` plus repaint on `visibilitychange`, scoped `sessionStorage` keys per tab via `window.name` (`client/src/net/wsClient.ts`), and handled `Blob` binary fallback.
- **Regression Guard:** Verify end-to-end in headless Chrome with the spectator tab in the **background** while both drawers draw, asserting canvas pixels without refocusing.

### [2026-12-29] Windows Port 8080 Split-Stack Collision & Leftover Third-Party Service Worker on `localhost` (Phase 5)
- **Symptoms:** The Home screen stayed stuck on `Connecting...` while browser DevTools logged `404` for unrelated chunk filenames, `Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html"`, and `site.webmanifest` syntax errors.
- **Root Cause:** (1) On Windows, Winsock allows one process bound to `127.0.0.1:8080` and another bound to `[::]:8080` simultaneously without error, splitting `localhost:8080` requests across two servers. (2) A Service Worker / CacheStorage left behind by another PWA previously opened on `http://localhost:8080` intercepted requests for its old chunks and manifest. (3) `newSPAHandler` returned `200 text/html` (SPA fallback) for missing static assets instead of `404`.
- **Fix:** Added an early Service Worker & CacheStorage cleanup script in `client/index.html` (loop-guarded by `sessionStorage` key `dc_sw_cleaned`) plus an inline SVG data-URI favicon; added `isLoopbackPortInUse` and `acquireServerListener` in `server/main.go` to probe both `127.0.0.1` and `[::1]` and auto-fallback across `8080–8090` when `PORT` is unset; added a self-unregistering kill-switch for `/sw.js` and `/service-worker.js`; and updated `newSPAHandler` to return `404` (`Cache-Control: no-store`) for missing `api/`, `assets/`, `_app/`, or extensioned asset paths.
- **Regression Guard:** Added unit tests `TestNewSPAHandlerAsset404AndSWCleanup` and `TestLoopbackPortConflictDetection` in `server/main_test.go`.

### [2026-12-29] Tailwind v4 `landscape:flex` Overriding `lg:hidden` on Desktop (Mobile UI Polish)
- **Symptoms:** After making mobile brush sliders responsive (`portrait` horizontal docked strip vs `landscape` left vertical bar), the vertical mobile slider bar leaked onto desktop viewports (`1280×720`) because desktop is also `orientation: landscape`.
- **Root Cause:** In Tailwind CSS v4 stylesheet emission order, `landscape:flex` took precedence over `lg:hidden`.
- **Fix:** Changed the vertical slider utility to `hidden max-lg:landscape:flex` in `client/src/components/MobileEdgeSliders.tsx` and wrapped `<MobileEdgeSliders />` in `<div className="lg:hidden shrink-0">` inside `client/src/app/DrawerWorkspace.tsx`.
- **Regression Guard:** Verify computed styles and screenshots across **portrait (`390×844`)**, **landscape (`844×390`)**, and **desktop (`1280×720`)** whenever changing responsive `portrait:`/`landscape:` classes.
