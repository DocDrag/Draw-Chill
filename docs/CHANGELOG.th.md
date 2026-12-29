> [English](CHANGELOG.md) | **ภาษาไทย**

# CHANGELOG.th.md — บันทึกความคืบหน้าโปรเจกต์

สรุปการเปลี่ยนแปลงสำคัญแยกตาม Phase / วันที่

---

## [Mobile UX, 50 Layers & Reliability] — 2026-12-29
- **ปรับปรุง UX มือถือแนวตั้ง/แนวนอน (`MobileEdgeSliders.tsx`, `DrawerWorkspace.tsx`):**
  - **แนวตั้ง (`portrait`):** ย้ายสไลด์ `ขนาด` / `ทึบ` มาเป็นแถบแนวนอน 2 แถวเต็มความกว้างเหนือเมนูด้านล่าง (สไตล์ ibis Paint X) ไม่ทับกระดาษ `4:5`
  - **แนวนอน (`landscape`):** คงสไลด์แนวตั้งด้านซ้ายพร้อมปุ่มสลับสี ลดความสูงเป็น `h-20` และจัดกึ่งกลางในช่องว่างระหว่างแถบบน–ล่างไม่ให้ชน `≡` หรือเมนู และกันไม่ให้หลุดขึ้นเดสก์ท็อปด้วย `max-lg:landscape:flex` + wrapper `lg:hidden`
  - **แถบล่าง 6 ปุ่ม:** `พู่กัน · ยางลบ · ถังสี · สี · เลเยอร์ · เพิ่ม` (ย้าย `สี` กับ `เลเยอร์` ลงล่าง และย้าย `เต็มจอ` ขึ้นบน)
  - **Badge เลขเลเยอร์ที่กำลังเลือก:** ปุ่มเลเยอร์แสดงลำดับชั้นที่เลือกอยู่ (ล่างขึ้นบน) แทนจำนวนรวม
  - **ปุ่มเพิ่มจำเครื่องมือล่าสุด (Sticky Sub-tool Slot):** จำเครื่องมือเสริมล่าสุด (`รูปทรง / ขยับ / ดูดสี / เลื่อน`) พร้อมมุมสามเหลี่ยม — แตะครั้งแรกสลับใช้งานทันที แตะซ้ำเพื่อเปิดเมนูเปลี่ยน
  - **แยกปุ่มซ่อนแผงกับเต็มจอ (`Icons.tsx`, `DrawerWorkspace.tsx`):** แถบบนมีปุ่ม **ซ่อนแผง (Zen Mode)** และ **เต็มจอ (`Fullscreen API`)** แยกอิสระ (ซ่อนแถบ URL บน Android/คอม พร้อม toast แนะวิธีบน iPhone)
- **ขยายเพดานเลเยอร์เป็น 50 (`protocol.ts`, `protocol.go`, `canvas_sync.go`, `canvas_sync_test.go`, `PROTOCOL.th.md`):** เพิ่มจาก `10` เป็น `50` เลเยอร์ต่อกระดาษ
- **ความเสถียรและป้องกันพอร์ตชน (`server/main.go`, `server/main_test.go`, `client/index.html`, `wsClient.ts`, `HomeView.tsx`):**
  - เปิด dual-stack listener (`:<port>`), ตรวจพอร์ตชนทั้ง `127.0.0.1` และ `[::1]` พร้อมสลับพอร์ตอัตโนมัติในช่วง `8080–8090` เมื่อไม่ได้ระบุ `PORT`
  - เพิ่มสคริปต์ล้าง Service Worker/CacheStorage เก่าที่ค้างบน `localhost` + kill-switch `/sw.js`, `/service-worker.js` + SVG data-URI favicon
  - แก้ `newSPAHandler` ให้คืน `404` (`Cache-Control: no-store`) สำหรับไฟล์ static/manifest/API ที่หาไม่เจอแทน `200 text/html`
  - แก้ข้อความสถานะตอนเชื่อมต่อล้มเหลว (`เชื่อมต่อไม่สำเร็จ กำลังลองใหม่...`) และเอาคำศัพท์นักพัฒนา (`Phase 1–5`) ออกจากหน้าแรก
- **จำกัดจำนวนห้อง/คนต่อห้อง & อายุห้องร้างผ่าน env (`server/protocol.go`, `server/room.go`, `server/client.go`, `server/main.go`, `RoomCapacityControl.tsx`, `LobbyView.tsx`, `StageShellView.tsx`, `DrawerWorkspace.tsx`):**
  - เพิ่ม `MAX_ROOMS` (ค่าเริ่มต้น `5`, `0` = ไม่จำกัด), cooldown สร้างห้องต่อการเชื่อมต่อ (`3 วิ`), และ `EMPTY_ROOM_TTL_MIN` (ค่าเริ่มต้น `2` นาที, ตรวจล้างทุก `30 วิ`) พร้อมตั้งเวลาจองสล็อตผู้วาดตอนหลุด (`DrawerGrace`) ให้ตรงกับอายุห้องร้าง
  - เพิ่ม `max_participants` ต่อห้อง (ค่าเริ่มต้น `5` คน, Host ปรับได้ตลอดเป็น `0` = ไม่จำกัด หรือ `2–100`) ส่ง error `ROOM_FULL` / `SERVER_FULL` โดยไม่เตะคนเดิมเมื่อลดเพดาน และผู้เล่นที่ต่อกลับด้วย `session_token` เดิมเข้าได้เสมอแม้ห้องเต็ม
  - ปรับข้อความแถบแจ้งเตือนต่อกลับใน `StageShellView.tsx` ไม่ฮาร์ดโค้ด `60 วินาที` และเพิ่มคู่มือ env ลงใน `README.md` / `README.th.md`
- **เอกสาร 2 ภาษา:** เพิ่มเอกสารครบทั้งอังกฤษและไทย (`*.md` + `*.th.md`) ทุกไฟล์

## [UX Overhaul] — 2026-12-28 (ยกเครื่อง UI มือถือ/คอม + Unified Undo/Redo ทุกคำสั่ง)
- **Unified Command History (50 ขั้นตอน) (`client/src/canvas/engine.ts`):**
  - รองรับ **Undo / Redo ได้จริงทุกการกระทำ**: วาดเส้น/ลบ/เทสี/รูปทรง/ล้าง/ขยับภาพ, **รวมเลเยอร์ลง (`Merge Down`) แยกกลับเป็น 2 เลเยอร์เดิมครบทุกพิกเซล**, **ลบเลเยอร์** กู้คืนตำแหน่งเดิมครบ, เพิ่ม/ทำสำเนาเลเยอร์, สลับลำดับ, ปรับ Opacity/Visibility/ชื่อ/Alpha Lock และเปลี่ยนสีพื้นหลัง — พร้อมส่งซิงก์ให้เซิร์ฟเวอร์และผู้ชมตรงกัน 100%
- **เครื่องมืออำนวยความสะดวกใหม่:** **Alpha Lock (`α ล็อก`)**, **ทำสำเนาเลเยอร์**, **ลากวางสลับเลเยอร์ (`LayersPanel.tsx`)**, **ขยับภาพในเลเยอร์ (`V`)**, **พลิกกระจก (`M`)**, **Zen Mode (`Tab`)**, **Spring-loaded key hold (`E/I/H/V`)**, และ **`Shift + Alt + ลากซ้าย-ขวา`** ปรับขนาดหัวแปรงสด
- **UI คอมพิวเตอร์ & หน้าผู้ชม (`DrawerWorkspace.tsx`, `SpectatorWorkspace.tsx`):** แถบซ้าย Icon Rail `56px` + แผงขวาแบ่งครึ่งบน-ล่างให้เห็นเลเยอร์ตลอดไม่ต้อง scroll; หน้าผู้ชมซูม/เลื่อนดูรายละเอียดและซ่อนแถบได้

## [Phase 4 & 5] — 2026-12-28 (เครื่องมือเสริมครบชุด, รูปทรง, ธีม และความพร้อม Deploy)
- **ถังสี Web Worker (`fill.ts`, `fill.worker.ts`):** Scanline Flood Fill แยกเธรดพร้อม visited guard, ความเผื่อสี (`0–100`), อ้างอิงทุกเลเยอร์ที่แสดงได้ และ 1px anti-alias under-fill ซิงก์ด้วย `0x11 LAYER_REPLACE`
- **หลอดดูดสี (`I` / `Alt`), รูปทรงพื้นฐาน (`Shift` ล็อกสัดส่วน), Zoom/Pan & Pinch**, **หน้าต่างคีย์ลัด (`?` / `F1`)**, **ธีมสว่าง/มืด**, แถบแจ้งต่อกลับ 60 วิ, กล่องยืนยันออกห้อง และ `beforeunload`
- **Deployment Ready:** เพิ่ม `Dockerfile` (multi-stage) และ `.dockerignore`
- **Unit Tests:** ขยาย `client/src/canvas/canvas.test.ts` ทดสอบ flood fill, zoom และ shortcut

## [Phase 3] — 2026-12-28 (ระบบเลเยอร์ + ซิงก์เรียลไทม์ + หน้าผู้ชม)
- **โปรโตคอล & Go Backend (`server/canvas_sync.go`, `docs/PROTOCOL.th.md`):** รองรับคำสั่งเลเยอร์ (`layer_add` เดิมสูงสุด 10, `layer_delete`, `layer_reorder`, `layer_update`, `layer_merge`, `set_background`), zero-copy binary relay (`0x01`–`0x03`), ตรวจสิทธิ์สล็อต, Hybrid Sync (`0x10 LAYER_SNAPSHOT` + post-snapshot stroke buffer + `0x11 LAYER_REPLACE`) และ `server/canvas_sync_test.go`
- **Frontend (`client/src/`):** อัปเกรด `CanvasEngine` เป็น multi-layer, สร้าง `RemoteCanvasRenderer` (`createImageBitmap`), `LayersPanel.tsx`, `SpectatorWorkspace.tsx` (50/50, แจ้งเตือนหมุนจอ, focus 1 ฝั่ง, ส่งออกรูปคู่ PNG) และทดสอบ binary codec ใน `canvas.test.ts`

## [Phase 2] — 2026-12-28 (หน้ากระดาษและเครื่องมือวาดรูปหลัก)
- **Pure-TS Canvas 2D Engine (`960 × 1200 px`):** พู่กัน 5 แบบ (`round`, `soft`, `pencil`, `marker`, `spray` + `mulberry32`), ยางลบ 2 แบบ (`hard`/`soft`), curve smoothing, stabilizer (`0–10`), Pointer Events + coalesced events + แรงกดปากกาจริง, Bounding-Box Undo/Redo และ Export PNG
- **UI ผู้วาด:** ถาดสี SV/Hue/RGB/HEX, สลับสี (`X`), สีล่าสุด/พื้นฐาน, แผงหัวแปรง, คีย์ลัด `e.code` (ใช้ได้ทั้งแป้นไทย/อังกฤษ), วงกลมตัวอย่างตามเคอร์เซอร์, Responsive Layout และชุดเทส `canvas.test.ts`

## [Phase 1] — 2026-12-28 (โครงสร้างพื้นฐานและ Lobby MVP)
- **เอกสารตั้งต้น:** สร้าง README, STANDARDS, PROTOCOL (v1), BUGLOG และ CHANGELOG
- **Go Backend (`server/`):** `net/http` + `github.com/coder/websocket` + `//go:embed all:static`, ห้อง in-memory, รหัสห้อง 6 ตัว, โอนสิทธิ์ Host (5 วิ), ล็อกสล็อต, นับถอยหลัง 3-2-1, แก้หัวข้อได้ทุกจังหวะ, Late Join เป็นผู้ชม, Reconnect 60 วิ, slow-client isolation, ล้างห้องร้าง และ `server/room_test.go`
- **Frontend (`client/`):** React + TypeScript + Vite + Tailwind CSS v4 (หน้าแรก, Lobby, StageShellView, คัดลอกลิงก์รองรับ LAN HTTP)
- **Launcher (`start.bat`):** ดับเบิลคลิกเปิดใช้งานบน Windows ค้นหา Go/Node อัตโนมัติ, ปิด process เก่าก่อนรันใหม่, รองรับ `--rebuild`, `--no-browser` และ `PORT` env
