> **English** | [ภาษาไทย](STANDARDS.th.md)

# STANDARDS.md — Development Standards for Draw Chill

This document defines the architecture rules and coding conventions shared across the Go backend (`server/`) and TypeScript frontend (`client/`).

## 1. Core Architecture
- **100% Decoupled Canvas Engine:** Drawing loops, layers, brushes, curve smoothing, and `requestAnimationFrame` must live in pure TypeScript modules under `client/src/canvas/`. Never store stroke points or per-frame drawing state in React state so rendering stays smooth at 60–120 FPS.
- **Logical Canvas Size:** Always use **`960 × 1200 px`** (`4:5` portrait) across all devices so brush widths and coordinates match between drawers and spectators.
- **Single Source of Truth for Protocol:** All JSON messages and binary frames must match [docs/PROTOCOL.md](docs/PROTOCOL.md) in field names, byte layouts, and types.

## 2. Bandwidth-Efficient Network Protocol
- **Never Send Strokes as JSON:** Stroke data must be transmitted as **Binary Frames (`ArrayBuffer`)** at **5 bytes/point** (`x: uint16`, `y: uint16`, `pressure: uint8`).
  - **Negative Canvas Padding:** Before encoding to `uint16`, apply `+512 px` offset and `×16` scale (`encoded = round((coord + 512) * 16)`, clamped to `0..65535`) so large brushes can enter and exit canvas edges smoothly without distortion.
- **Never Send Snapshots as Base64:** Layer snapshots for Late Join, Undo/Redo, Flood Fill, Shapes, Move, and Merge must be sent as **Binary Image Blobs** (`image/webp` with `image/png` fallback).
- **Deterministic Noise & Cross-Device Fill:**
  - Attach `seed (uint32)` to `STROKE_BEGIN` so randomized brushes (Spray/Pencil) render identically on every viewer's device.
  - Flood Fill sends its resulting layer as `LAYER_REPLACE` (binary image) instead of asking viewers to re-run flood fill locally, preventing anti-aliasing mismatch leaks.
- **Peek Stream Control:** When a drawer disables "Peek other side" (`set_peek: false`), the server must not send binary stroke frames from the opposing slot to save bandwidth.

## 3. Go Backend Rules (`server/`)
- **Never Hold `room.mu` Across Network I/O:** Enqueue outbound frames via each client's non-blocking channels (`ctrlCh`, `binCh`).
- **Slow-Client Isolation:** If a viewer's `binCh` is full, drop binary frames for that client rather than blocking the room or stalling drawers. Disconnect only when `ctrlCh` overflows.
- **Server-Authoritative Checks:** Validate all permissions on the server — only `host_id` can call `set_topic` and `return_to_lobby`; only `drawer1`/`drawer2` can emit strokes for their own slot; newcomers joining during `countdown`/`drawing` without a matching `session_token` are assigned `spectator` automatically.
- **Static Embed Path:** `//go:embed all:static` targets `server/static/` (which keeps `.keep` as a placeholder). Vite outputs directly into `../server/static` while preserving `.keep`.
- **Static Asset 404 & Port Safety:** `newSPAHandler` must return `404` (with `Cache-Control: no-store`) for missing paths under `api/`, `assets/`, `_app/`, or paths with file extensions — never fall back to `200 text/html`. Startup port binding checks both `127.0.0.1` and `[::1]` to avoid Windows split-stack collisions.

## 4. Frontend & UX Rules (`client/`)
- **Language Split:** On-screen UI labels, buttons, and user alerts are in **Thai**; identifiers, functions, types, technical comments, and opcodes are in **English**.
- **Canvas & Mobile Ergonomics:** Keep the workspace background neutral so perceived colors do not shift; apply `touch-action: none` on canvases to stop page scrolling while drawing on phones/tablets.
- **LAN HTTP Clipboard Fallback:** Provide a fallback for `navigator.clipboard` so copying invite links works on plain HTTP origins (`http://192.168.x.x` or `http://100.x.x.x`).

## 5. Standard Verification Commands
- **Go Tests:** `cd server && go test -v ./...` *(omit `-race` on Windows machines without GCC)*
- **Canvas Unit Tests:** `cd client && node --test src/canvas/canvas.test.ts`
- **Frontend Type-check + Build:** `npm --prefix client run build`
- **Go Single-Binary Build:** `cd server && go build -o drawserver.exe .`
