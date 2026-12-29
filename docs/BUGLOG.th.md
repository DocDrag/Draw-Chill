> [English](BUGLOG.md) | **ภาษาไทย**

# BUGLOG.th.md — ประวัติบัคที่สำคัญและวิธีป้องกันซ้ำ

บันทึก **เฉพาะบัคที่หาสาเหตุยากหรือมีโอกาสกลับมาพังซ้ำ (regression)** เช่น race condition, เส้นเพี้ยนข้ามเบราว์เซอร์, ปัญหา snapshot/stroke ทับกัน, หรือปัญหาการเชื่อมต่อบน LAN/มือถือ *(บัคเล็กน้อยปล่อยไว้ใน git commit ไม่ต้องจด)*

## รูปแบบการบันทึก

```markdown
### [YYYY-MM-DD] ชื่อบัคสั้น ๆ (Phase X)
- **อาการ:** เกิดอะไรขึ้นและทำซ้ำยังไง
- **สาเหตุ:** ต้นตอจริง (Root cause)
- **วิธีแก้:** แก้ที่ไฟล์/ฟังก์ชันไหน
- **ป้องกันซ้ำ:** เพิ่ม unit test หรือกฎอะไรใน STANDARDS.th.md
```

---

## รายการบันทึก

### [2026-12-28] เซิร์ฟเวอร์เก่าค้างใน RAM ตอน build ทับและแท็บเก่าไม่รีโหลดโค้ดใหม่ (Phase 3)
- **อาการ:** build `server/drawserver.exe` ใหม่สำเร็จแล้ว แต่เมื่อเปิดใช้งานยังเห็นโค้ด Phase เก่าหรือเส้นวาดไม่ซิงก์ข้ามแท็บ
- **สาเหตุ:** บน Windows คำสั่ง `go build -o drawserver.exe .` ทับไฟล์สำเร็จแม้ process เก่าที่ฝังหน้าเว็บเวอร์ชันเดิมยังค้างอยู่ใน RAM บนพอร์ต `8080`, `index.html` ไม่มี `Cache-Control: no-store`, และแท็บเก่าที่ auto-reconnect ยังรัน JS เก่าในหน่วยความจำ
- **วิธีแก้:** เพิ่มการส่ง `hello` พร้อม `build_id` (SHA-256 ของ `static/index.html`) บน `/ws` และ `/api/health` (`server/main.go`, `server/protocol.go`), ให้ `client/src/App.tsx` auto-reload เมื่อ `build_id` เปลี่ยน, ตั้ง `Cache-Control: no-cache, no-store, must-revalidate` และให้ `start.bat` ปิด `drawserver.exe` ตัวเก่าก่อนรันใหม่
- **ป้องกันซ้ำ:** เปิด/รีสตาร์ทผ่าน `start.bat` เสมอ และเช็ก `build_id` จาก `/api/health` ใน smoke test

### [2026-12-28] หน้าผู้ชมไม่เรนเดอร์สดเมื่อแท็บอยู่เบื้องหลัง/หน้าต่างไม่โฟกัส และ Duplicate Tab แย่ง session กัน (Phase 3)
- **อาการ:** เมื่อผู้ชมเปิดแท็บไว้เบื้องหลังหรือจัดหน้าต่างซ้อนกัน เส้นที่ผู้วาด 1/2 วาดไม่ปรากฏสดทันที และหากใช้เมนู Duplicate Tab แท็บทั้งสองจะแย่งการเชื่อมต่อกัน
- **สาเหตุ:** `RemoteCanvasRenderer` (`client/src/canvas/spectator.ts`) รอ `requestAnimationFrame` อย่างเดียวซึ่ง Chromium หยุดพักเมื่อแท็บไม่ active/occluded; และ `Duplicate Tab` คัดลอก `sessionStorage` จึงได้ `session_token` ซ้ำกัน
- **วิธีแก้:** ให้ `RemoteCanvasRenderer.scheduleRender` วาด dirty rect ลง `displayCtx` ทันทีแบบ synchronous + repaint ตอน `visibilitychange`, และแยกคีย์ session ต่อแท็บด้วย `window.name` (`client/src/net/wsClient.ts`) พร้อมรองรับ `Blob` fallback
- **ป้องกันซ้ำ:** ทดสอบ end-to-end ใน headless Chrome โดยเปิดแท็บผู้ชมเป็น **background tab** ขณะผู้วาด 1 และ 2 วาด แล้วตรวจพิกเซล canvas ทั้งสองฝั่งโดยไม่ต้องสลับโฟกัสกลับมา

### [2026-12-29] พอร์ต 8080 ชนแบบ Split-Stack บน Windows และ Service Worker เก่าของแอปอื่นค้างบน localhost (Phase 5)
- **อาการ:** หน้าเว็บค้าง `กำลังเชื่อมต่อ...` และ Console ขึ้น `404` สำหรับ chunk เก่า, `Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html"`, และ `site.webmanifest` syntax error
- **สาเหตุ:** (1) บน Windows Winsock อนุญาตให้โปรเซสหนึ่งจับ `127.0.0.1:8080` และอีกโปรเซสจับ `[::]:8080` พร้อมกันโดยไม่ error ทำให้คำขอ `localhost:8080` ถูกแยกไปคนละเซิร์ฟเวอร์ (2) Service Worker / CacheStorage จากเว็บแอปอื่นที่เคยเปิดบน `localhost:8080` ยังค้างอยู่ในเบราว์เซอร์และดักคำขอไปหา chunk/manifest เก่า (3) `newSPAHandler` คืน `200 text/html` (SPA fallback) ให้ไฟล์ static ที่ไม่พบแทนที่จะคืน `404`
- **วิธีแก้:** เพิ่มสคริปต์ล้าง Service Worker และ CacheStorage ที่ค้างอยู่ตั้งแต่ `<head>` ใน `client/index.html` (กันวนลูปด้วย `sessionStorage` key `dc_sw_cleaned`) พร้อม SVG data-URI favicon; ใน `server/main.go` เพิ่ม `isLoopbackPortInUse` + `acquireServerListener` ตรวจชนทั้ง `127.0.0.1` และ `[::1]` พร้อมสลับพอร์ตอัตโนมัติในช่วง `8080–8090` เมื่อไม่ได้ระบุ `PORT`, เพิ่ม kill-switch สำหรับ `/sw.js` และ `/service-worker.js`, และให้ `newSPAHandler` คืน `404` (`Cache-Control: no-store`) สำหรับ path ใต้ `api/`, `assets/`, `_app/` หรือที่มีนามสกุลไฟล์
- **ป้องกันซ้ำ:** เพิ่ม unit test `TestNewSPAHandlerAsset404AndSWCleanup` และ `TestLoopbackPortConflictDetection` ใน `server/main_test.go`

### [2026-12-29] Tailwind v4 `landscape:flex` ทับ `lg:hidden` ทำให้สไลด์มือถือโผล่บนเดสก์ท็อป (Mobile UI Polish)
- **อาการ:** หลังปรับสไลด์มือถือเป็น 2 โหมด (`portrait` แนวนอนล่าง / `landscape` แนวตั้งซ้าย) พบว่าสไลด์มือถือด้านซ้ายโผล่ทับแถบเครื่องมือบนจอคอม (`1280×720`) เพราะจอคอมถือเป็น `orientation: landscape` ด้วย
- **สาเหตุ:** ลำดับ stylesheet ใน Tailwind CSS v4 ทำให้ `landscape:flex` ชนะ `lg:hidden`
- **วิธีแก้:** เปลี่ยนคลาสเป็น `hidden max-lg:landscape:flex` ใน `client/src/components/MobileEdgeSliders.tsx` และหุ้ม `<MobileEdgeSliders />` ด้วย `<div className="lg:hidden shrink-0">` ใน `client/src/app/DrawerWorkspace.tsx`
- **ป้องกันซ้ำ:** ทุกครั้งที่แก้คลาส `portrait:`/`landscape:` ให้จับภาพตรวจทั้ง **แนวตั้ง (`390×844`)**, **แนวนอน (`844×390`)**, และ **เดสก์ท็อป (`1280×720`)**
