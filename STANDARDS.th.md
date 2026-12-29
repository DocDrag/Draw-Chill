> [English](STANDARDS.md) | **ภาษาไทย**

# STANDARDS.th.md — มาตรฐานการพัฒนาโปรเจกต์วาดรูปชิล ๆ

เอกสารนี้รวมกฎสถาปัตยกรรมและมาตรฐานโค้ดที่ต้องยึดตรงกันทั้งฝั่ง Go (`server/`) และ TypeScript (`client/`)

## 1. สถาปัตยกรรมหลัก
- **แยก Canvas ออกจาก React 100%:** ลูปการวาด, เลเยอร์, หัวแปรง, curve smoothing และ `requestAnimationFrame` ต้องอยู่ในคลาส TypeScript ล้วนใต้ `client/src/canvas/` ห้ามเก็บพิกัดจุดวาดหรือสถานะเฟรมไว้ใน React state เพื่อรักษาความลื่น 60–120 FPS
- **กระดาษกลาง (Logical Canvas):** ใช้ขนาดมาตรฐาน **`960 × 1200 px`** (`4:5` แนวตั้ง) เสมอทุกอุปกรณ์ เพื่อให้ขนาดเส้นและตำแหน่งพิกัดตรงกันทั้งผู้วาดและผู้ชม
- **Single Source of Truth สำหรับโปรโตคอล:** ทุกข้อความ JSON และ Binary Frame ต้องตรงกับ [docs/PROTOCOL.th.md](docs/PROTOCOL.th.md) ทั้งชื่อฟิลด์ โครงสร้างไบต์ และชนิดข้อมูล

## 2. มาตรฐานการประหยัดเน็ต (Network Protocol)
- **ห้ามส่งเส้นวาดเป็น JSON:** ข้อมูลการลากเส้นต้องส่งเป็น **Binary Frame (`ArrayBuffer`)** โดยใช้ **5 ไบต์/จุด** (`x: uint16`, `y: uint16`, `pressure: uint8`)
  - **พิกัดติดลบขอบกระดาษ:** ก่อนเข้ารหัสเป็น `uint16` ต้องบวก padding offset `+512 px` และคูณ scale `×16` (`encoded = round((coord + 512) * 16)`, clamp `0..65535`) เพื่อให้ลากหัวแปรงใหญ่ทะลุขอบเข้า-ออกกระดาษได้โดยไม่เบี้ยว
- **ห้ามส่ง Snapshot เป็น base64:** ภาพเลเยอร์สำหรับ Late Join / Undo / Redo / Flood Fill / รูปทรง / ขยับ / รวมเลเยอร์ ต้องส่งเป็น **Binary Image Blob** (`image/webp` พร้อม fallback `image/png`)
- **หัวแปรงสุ่ม & ถังสีข้ามเครื่อง:**
  - แนบ `seed (uint32)` ไปกับ `STROKE_BEGIN` เพื่อให้หัวแปรงที่มีการกระจายจุด (Spray/Pencil) สุ่มออกมาตรงกันทุกเครื่อง
  - คำสั่งถังสี (Flood Fill) ส่งผลลัพธ์เป็น `LAYER_REPLACE` (ภาพเลเยอร์ binary) แทนการให้เครื่องผู้ชมคำนวณเทสีเอง เพื่อกันสีรั่วไม่ตรงกัน
- **Peek Stream Control:** เมื่อผู้วาดปิดปุ่ม "ดูอีกฝั่ง" (`set_peek: false`) เซิร์ฟเวอร์ต้องไม่ส่งเฟรมวาดของอีกฝั่งให้ เพื่อประหยัดแบนด์วิดท์

## 3. กฎฝั่ง Go Backend (`server/`)
- **ห้ามถือ Lock (`room.mu`) ข้ามงาน I/O:** ส่งข้อความออกผ่าน channel ของแต่ละ client (`ctrlCh`, `binCh`) แบบ non-blocking เท่านั้น
- **Slow-client Isolation:** หาก `binCh` ของผู้ชมคนไหนเต็ม ให้ทิ้งเฟรม binary ของคนนั้นแทนการบล็อกห้องหรือทำให้ผู้วาดหน่วง (หาก `ctrlCh` เต็มจึงตัดการเชื่อมต่อ)
- **Server-authoritative Security:** ตรวจสอบสิทธิ์ทั้งหมดที่เซิร์ฟเวอร์เสมอ — เฉพาะ `host_id` แก้หัวข้อ (`set_topic`) และกด `return_to_lobby` ได้, เฉพาะ `drawer1`/`drawer2` ส่งเส้นเข้าสล็อตตัวเองได้, ผู้เข้าใหม่ระหว่าง `countdown`/`drawing` (ไม่มี `session_token` เดิม) ถูกกำหนดเป็น `spectator` อัตโนมัติ
- **Static Embed Path:** `//go:embed all:static` ชี้ไปยัง `server/static/` (ซึ่งมี `.keep` เป็น placeholder) และให้ Vite build มาลง `../server/static` โดยรักษา `.keep` ไว้
- **ป้องกัน 404 MIME ผิด & พอร์ตชน:** `newSPAHandler` ต้องคืน `404` (พร้อม `Cache-Control: no-store`) สำหรับ path ใต้ `api/`, `assets/`, `_app/` หรือที่มีนามสกุลไฟล์ ไม่ส่ง `200 text/html` กลับไป; และตอนเปิดพอร์ตต้องตรวจชนทั้ง `127.0.0.1` และ `[::1]` เพื่อกันปัญหา split-stack บน Windows

## 4. กฎฝั่ง Frontend & UX (`client/`)
- **ภาษา:** ข้อความบนหน้าจอ (UI), ปุ่ม และแจ้งเตือนเป็น **ภาษาไทย**; ชื่อตัวแปร, ฟังก์ชัน, type, คอมเมนต์เทคนิค และ opcode เป็น **ภาษาอังกฤษ**
- **Canvas & Mobile Ergonomics:** พื้นหลังรอบกระดาษใช้สีกลาง (Neutral) เพื่อไม่ให้เพี้ยนสี; หน้ากระดาษต้องใส่ `touch-action: none` เพื่อกันจอเลื่อนตอนวาดบนมือถือ/แท็บเล็ต
- **การคัดลอกลิงก์บน LAN (HTTP):** ต้องมี fallback สำหรับ `navigator.clipboard` เพื่อรองรับการกดคัดลอกบน `http://192.168.x.x` หรือ `http://100.x.x.x`

## 5. คำสั่งตรวจสอบมาตรฐาน
- **Go Tests:** `cd server && go test -v ./...` *(หมายเหตุ: เครื่อง Windows ที่ไม่มี GCC ไม่ใช้ flag `-race`)*
- **Canvas Unit Tests:** `cd client && node --test src/canvas/canvas.test.ts`
- **Frontend Type-check + Build:** `npm --prefix client run build`
- **Go Single-Binary Build:** `cd server && go build -o drawserver.exe .`
