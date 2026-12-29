> **English** | [ภาษาไทย](README.th.md)

# Draw Chill (วาดรูปชิล ๆ)

A cozy, self-hosted real-time drawing web app for **2 drawers + live spectators**. No word guessing, no timers, no winners or losers — open a room, share the invite link, and draw together live from desktop, tablet, or phone.

Runs as a **single self-hosted binary (Go + React)** over local Wi-Fi or across homes via **Tailscale / ZeroTier**, with no cloud server required.

> **Note:** This project was **vibe coded with Gemini 4**.

---

## Step 1: Install Prerequisites (One-Time Setup)

Open **Command Prompt (`cmd`)**, paste this command, and press Enter:

```bat
winget install -e --id GoLang.Go && winget install -e --id OpenJS.NodeJS.LTS
```

> **No `winget`?** Download the standard installers and click Next until finished:
> - Go: https://go.dev/dl/
> - Node.js (LTS): https://nodejs.org/
>
> *Note:* You do **not** need to configure `PATH` manually — `start.bat` automatically detects the standard Go and Node.js install locations on Windows.

---

## Step 2: Run Immediately

### Option 1: Double-Click (Easiest)
Double-click **`start.bat`** inside the project folder:
- **First launch:** Automatically installs frontend packages, builds the React client, builds the Go server binary (`server/drawserver.exe`), and opens your browser (takes ~1 minute).
- **Next launches:** Starts in a fraction of a second.
- **Stop the server:** Press `Ctrl+C` or close the black console window.

### Option 2: One-Line Copy-Paste in `cmd`
```bat
git clone https://github.com/DocDrag/Draw-Chill.git && cd Draw-Chill && start.bat
```

### Handy Launcher Flags

| Goal | Command (`cmd`) |
|---|---|
| Rebuild everything after pulling updates | `start.bat --rebuild` |
| Start without auto-opening a browser | `start.bat --no-browser` |
| Use a custom port (default `8080`) | `set PORT=3000 && start.bat` |
| Limit max rooms (default `5`, `0` = unlimited) | `set MAX_ROOMS=10 && start.bat` |
| Set empty room / drawer grace TTL (default `2` min) | `set EMPTY_ROOM_TTL_MIN=10 && start.bat` |

### Environment Variables (Room Limits & Safety)

When sharing a temporary public link (e.g., via Cloudflare Tunnel or VS Code Port Forwarding), these environment variables protect your machine from spam rooms:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Listening port (auto-falls back across `8080–8090` if default is unset and busy) |
| `MAX_ROOMS` | `5` | Maximum concurrent rooms on the server (`0` = unlimited) |
| `EMPTY_ROOM_TTL_MIN` | `2` | Minutes before an empty room is deleted (also sets how long a disconnected drawer's slot stays reserved). Sweep runs every `30s`. Accepts decimals (e.g. `0.5` or `10`). |

**Example (combine multiple settings in `cmd`):**
```bat
set PORT=3000 && set MAX_ROOMS=3 && set EMPTY_ROOM_TTL_MIN=5 && start.bat
```

**Example (unlimited rooms for private LAN):**
```bat
set MAX_ROOMS=0 && start.bat
```

*Per-room limit:* Every new room defaults to **`5` participants max** — the **Host** can adjust it anytime in the Lobby or Drawing view to **Unlimited (`0`)** or **`2–100`** players. Existing members are never kicked if lowered, and disconnected players can always rejoin with their session token even when a room is full.

*Note:* If default port `8080` is already used by another program on your machine, the server detects conflicts on both `127.0.0.1` and `[::1]` and automatically switches to an open port in `8080–8090` with a startup notice.

---

## Step 3: Invite Friends to Draw or Watch

1. On startup, `start.bat` prints categorized URLs in the console window:
   - This computer: `http://localhost:8080`
   - Wi-Fi / LAN (same network): `http://192.168.1.xxx:8080`
   - VPN (e.g., Tailscale / ZeroTier): `http://100.x.x.x:8080`
2. Open the page → click **สร้างห้องใหม่ (Create Room)** → click **คัดลอกลิงก์เชิญ (Copy Invite Link)** and send it to friends.
3. **If friends on the same Wi-Fi cannot connect:**
   - When Windows Firewall prompts on first run, check **Private networks** and click **Allow**.
   - Or open `cmd` as **Administrator** and allow port `8080` with one command:
     ```bat
     netsh advfirewall firewall add rule name="DrawChill 8080" dir=in action=allow protocol=TCP localport=8080
     ```
4. **Playing across different networks for free:** Install **Tailscale** on both devices and share the `http://100.x.x.x:8080` link shown by `start.bat` — no router port forwarding needed.

---

## Features at a Glance

- **2 Drawers + Live Spectators** with 6-character room codes, server-synced 3-2-1 countdown, Host topic editing at any phase, Host auto-transfer, **per-room player limit (default `5`, Host adjustable `Unlimited` / `2–100`)**, **server room limit (`MAX_ROOMS`, default `5`)**, Late Join auto-spectator, and reconnect grace matching `EMPTY_ROOM_TTL_MIN` (default `2` min).
- **Pure-TS Canvas 2D Engine (`960 × 1200 px`, `4:5`):** 5 brushes, 2 eraser modes, Web Worker scanline flood fill, shapes (`Shift` constrain), eyedropper (`I` / `Alt`), move layer (`V`), horizontal mirror (`M`), stabilizer, and PNG export.
- **Up to 50 Layers:** Alpha Lock, duplicate, drag-and-drop reorder, opacity, visibility, rename, merge down, and background color.
- **Unified 50-Step Undo/Redo** across strokes, fill, shapes, clear, merge down, delete/add/duplicate/reorder layers, layer properties, and background color — synced live to spectators.
- **Desktop & Mobile UX:** Split desktop dock with always-visible layers, Zen mode (`Tab`), ibis Paint X–inspired portrait sliders + bottom bar (`พู่กัน · ยางลบ · ถังสี · สี · เลเยอร์ · เพิ่ม`), Procreate-style landscape edge sliders, sticky extra-tool slot, active-layer badge, separate Hide-Panels & browser Fullscreen buttons, 2-finger Undo / 3-finger Redo / long-press Eyedropper, Stylus-Only mode, and Light/Dark theme.
- **Minimal Server Footprint:** ~11 MB binary, ~15–30 MB RAM idle (~50–150 MB under active multi-room load), 1 vCPU is plenty.

---

## Developer Mode & Testing

Run two separate `cmd` windows for hot reload:

**Window 1 — Go Backend (port `8080`)**
```bat
cd server && go run .
```

**Window 2 — Vite Dev Server (port `5173`, proxies `/ws` → `8080`)**
```bat
cd client && npm install && npm run dev
```

**Checks & Builds**
```bat
cd server && go test -v ./...
```
```bat
cd client && node --test src/canvas/canvas.test.ts
```
```bat
npm --prefix client run build
```

---

## Deploy with Docker

A multi-stage [Dockerfile](Dockerfile) is included for **Fly.io / Railway / Render / VPS + Caddy** (WebSocket-ready, respects `PORT` env and auto-selects `wss://` on HTTPS):

```bat
docker build -t drawchill . && docker run -p 8080:8080 -e MAX_ROOMS=5 -e EMPTY_ROOM_TTL_MIN=2 drawchill
```

---

## Project Documentation

| English | ภาษาไทย | Description |
|---|---|---|
| [STANDARDS.md](STANDARDS.md) | [STANDARDS.th.md](STANDARDS.th.md) | Architecture rules, coding standards, and verification commands |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | [docs/PROTOCOL.th.md](docs/PROTOCOL.th.md) | Binary frame & JSON control message spec (Protocol v1) |
| [docs/BUGLOG.md](docs/BUGLOG.md) | [docs/BUGLOG.th.md](docs/BUGLOG.th.md) | Notable root causes, fixes, and regression guards |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | [docs/CHANGELOG.th.md](docs/CHANGELOG.th.md) | Development history by phase and date |
