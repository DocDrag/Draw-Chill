> [English](PROTOCOL.md) | **ภาษาไทย**

# PROTOCOL.th.md — สเปกเชื่อมต่อกลาง (Protocol v1)

เอกสารนี้กำหนดโครงสร้างข้อความระหว่าง **Go Server (`server/`)** และ **TypeScript Client (`client/`)**

- **WebSocket Endpoint:** `GET /ws`
- **Scheme:** เลือกอัตโนมัติตามหน้าเว็บ (`http:` → `ws://`, `https:` → `wss://`)
- **ขีดจำกัดขนาด:** JSON ≤ `8 KB`, Binary/WS Read ≤ `4 MB`
- **ขนาดกระดาษกลาง (Logical Canvas):** `960 × 1200 px` (แนวตั้ง `4:5`)

---

## 1. JSON Control Messages (Client → Server)

ส่งเฉพาะข้อความควบคุมความถี่ต่ำ ทุกข้อความเป็น JSON object ที่มีฟิลด์ `type`:

| `type` | ฟิลด์ที่ต้องส่ง | เงื่อนไข / คำอธิบาย |
|---|---|---|
| `create_room` | `name?: string` | สร้างห้องใหม่ (สุ่มรหัส 6 ตัวอักษรไม่ซ้ำ `O/0/I/1`), ผู้สร้างได้สิทธิ์ `host` |
| `join_room` | `room_code: string`, `name?: string`, `session_token?: string` | เข้าห้อง หากส่ง `session_token` ที่ตรงกับสล็อตเดิมจะดึงสิทธิ์/สล็อตกลับมา (Reconnect) หากเข้าใหม่หลังเริ่มแล้วจะถูกกำหนดเป็น `spectator` อัตโนมัติ |
| `leave_room` | *(ไม่มี)* | ออกจากห้องทันที (คืนสล็อตผู้วาด และโอนสิทธิ์ `host` ทันทีถ้าเป็นเจ้าของห้อง) |
| `select_role` | `role: "drawer1" \| "drawer2" \| "spectator"` | เลือกบทบาท — ใช้ได้เฉพาะตอนสถานะ `lobby` |
| `set_ready` | `ready: boolean` | เฉพาะ `drawer1`/`drawer2` — ยกเลิกพร้อม (`false`) ได้ทั้งใน `lobby` และระหว่าง `countdown` |
| `set_topic` | `topic: string` | เฉพาะ `host` — แก้ไขหัวข้อวาดรูปได้ทุกสถานะ (`lobby`, `countdown`, `drawing`) สูงสุด 80 ตัวอักษร ไม่ล้างกระดาษ |
| `set_peek` | `peeking: boolean` | เฉพาะ `drawer1`/`drawer2` — เปิด/ปิดการรับสตรีมภาพสดของอีกฝั่ง |
| `set_max_participants` | `max_participants: number` | เฉพาะ `host` — ตั้งจำนวนคนสูงสุดต่อห้อง (`0` = ไม่จำกัด หรือ `2..100`) ลดต่ำกว่าคนที่มีอยู่จะไม่เตะคนเดิมออก และผู้เล่นที่ต่อกลับด้วย `session_token` เดิมเข้าได้เสมอ |
| `return_to_lobby` | *(ไม่มี)* | เฉพาะ `host` — พาทุกคนกลับ `lobby` และรีเซ็ตสถานะพร้อม |
| `ping` | `t?: number` | ตรวจจับความหน่วง / ซิงก์เวลา |
| `layer_add` | `layer_id`, `insert_index`, `name` | *(เฉพาะผู้วาดในสถานะ `drawing`)* เพิ่มเลเยอร์ใหม่ (สูงสุด **50** เลเยอร์, `layer_id` ใน `1..250`) |
| `layer_delete` | `layer_id` | *(เฉพาะผู้วาดในสถานะ `drawing`)* ลบเลเยอร์ (ต้องเหลืออย่างน้อย 1 เลเยอร์) |
| `layer_reorder` | `layer_ids: number[]` | *(เฉพาะผู้วาดในสถานะ `drawing`)* สลับลำดับเลเยอร์จากล่างขึ้นบน (Bottom → Top) |
| `layer_update` | `layer_id`, `name?`, `visible?`, `opacity?`, `alpha_lock?` | *(เฉพาะผู้วาดในสถานะ `drawing`)* อัปเดตชื่อ / การมองเห็น / ความทึบ (`0..100`) / ล็อกความโปร่งใส (`alpha_lock`) |
| `layer_merge` | `source_id`, `target_id` | *(เฉพาะผู้วาดในสถานะ `drawing`)* รวมเลเยอร์ `source_id` ลง `target_id` แล้วส่งภาพ `0x11 LAYER_REPLACE` ตามทันที |
| `set_background` | `color: "#RRGGBB"` | *(เฉพาะผู้วาดในสถานะ `drawing`)* เปลี่ยนสีพื้นหลังกระดาษ |

---

## 2. JSON Control Messages (Server → Client)

| `type` | ฟิลด์ | คำอธิบาย |
|---|---|---|
| `hello` | `build_id`, `server_now` | ส่งทันทีหลังเปิด WebSocket เพื่อซิงก์เวลาและรีโหลดหน้าเว็บอัตโนมัติเมื่อเซิร์ฟเวอร์ถูก build ใหม่ |
| `welcome` | `client_id`, `session_token`, `room_code` | ส่งให้ client เมื่อสร้าง/เข้า/ต่อกลับห้องสำเร็จ (ให้เก็บ `session_token` ใน `sessionStorage` ต่อรหัสห้องและต่อแท็บ) |
| `room_state` | `room_code`, `host_id`, `topic`, `phase`, `countdown_ends_at`, `max_participants`, `server_now`, `participants[]` | สถานะห้องทั้งหมด — ใช้ซิงก์หน้า Lobby, รายชื่อ, เพดานคนในห้อง (`0` = ไม่จำกัด), สิทธิ์ Host และสถานะออนไลน์ |
| `topic_updated` | `topic`, `updated_by` | แจ้งหัวข้อใหม่ให้ทุกคนอัปเดตทันทีแบบไม่กระทบเส้นที่กำลังวาด |
| `phase_changed` | `phase`, `countdown_ends_at`, `server_now`, `reason?` | แจ้งเปลี่ยนสถานะ `lobby` ↔ `countdown` → `drawing` พร้อมเวลาเซิร์ฟเวอร์สำหรับนับถอยหลัง 3-2-1 |
| `error_msg` | `code`, `message` | แจ้งข้อผิดพลาดภาษาไทย (`ROOM_NOT_FOUND`, `ROLE_TAKEN`, `INVALID_PHASE`, `FORBIDDEN`, `BAD_REQUEST`, `RATE_LIMITED`, `NOT_IN_ROOM`, `ROOM_FULL`, `SERVER_FULL`) |
| `pong` | `t?`, `server_now` | ตอบกลับ `ping` |
| `canvas_meta` | `slot (0\|1)`, `background_color`, `layers[]` | เมทาดาตาของกระดาษฝั่ง `drawer1 (0)` / `drawer2 (1)` เรียง `layers` จากล่างขึ้นบน (`{ id, name, visible, opacity: 0..100, alpha_lock }`) |

### โครงสร้าง `ParticipantDTO`
```json
{
  "id": "c_a1b2c3d4",
  "name": "ผู้วาด 1",
  "role": "drawer1",
  "ready": true,
  "peeking": false,
  "connected": true,
  "is_host": true
}
```

### ค่า `phase` และ `role`
- `phase`: `"lobby"` | `"countdown"` | `"drawing"`
- `role`: `"drawer1"` | `"drawer2"` | `"spectator"`

---

## 3. Binary Frame Layout (Little-Endian)

ไบต์แรก (`byte[0]`) คือ **Opcode**, ไบต์ที่สอง (`byte[1]`) คือ **Drawer Slot** (`0 = drawer1`, `1 = drawer2` — เซิร์ฟเวอร์จะตรวจสอบว่าผู้ส่งเป็นเจ้าของสล็อตนั้นจริงก่อน relay แบบ zero-copy):

| Opcode | ชื่อ | โครงสร้าง Payload |
|---|---|---|
| `0x01` | `STROKE_BEGIN` *(17 ไบต์)* | `slot(1B)` + `layerId(1B)` + `toolFlags(1B: bit0=0 brush/1 eraser, bit7=alphaLock)` + `brushOrMode(1B: brush 0..4 / eraser 0..1)` + `R,G,B(3B)` + `opacity(1B: 1..255)` + `size(uint16 LE, 2B)` + `seed(uint32 LE, 4B)` + `strokeSeq(uint16 LE, 2B)` |
| `0x02` | `STROKE_POINTS` *(`3 + 5*N` ไบต์)* | `slot(1B)` + `count(uint8, 1B)` + ชุดจุดละ **5 ไบต์**: `x(uint16 LE, 2B)` + `y(uint16 LE, 2B)` + `pressure(uint8, 1B)` |
| `0x03` | `STROKE_END` *(2 ไบต์)* | `slot(1B)` |
| `0x10` | `LAYER_SNAPSHOT` *(`6 + img` ไบต์)* | `slot(1B)` + `layerId(1B)` + `mime(1B: 0=webp, 1=png)` + `strokeSeq(uint16 LE, 2B)` + `imageBytes(...)` — เก็บลง RAM เซิร์ฟเวอร์อย่างเดียว (ไม่ relay ซ้ำให้คนที่ดูอยู่) |
| `0x11` | `LAYER_REPLACE` *(`6 + img` ไบต์)* | `slot(1B)` + `layerId(1B)` + `mime(1B: 0=webp, 1=png)` + `strokeSeq(uint16 LE, 2B)` + `imageBytes(...)` — เก็บลง RAM และ relay ทันที (Undo/Redo/Clear/Merge/Fill/Shapes/Move) |

### การเข้ารหัสพิกัด (5 ไบต์/จุด รองรับนอกขอบกระดาษ)
- `OFFSET = 512`, `SCALE = 16`
- `encodeCoord(v) = clamp(round((v + 512) * 16), 0, 65535)` (ช่วง `-512 .. +3583.9375 px`, ความละเอียด `0.0625 px`)
- `decodeCoord(u) = (u / 16) - 512`
- `encodePressure(p) = clamp(round(p * 255), 0, 255)`

### การป้องกันเส้นหายช่วงรอยต่อ Snapshot
- เซิร์ฟเวอร์เก็บ **post-snapshot stroke buffer** (รายการ Binary Frame ตั้งแต่ `LAYER_SNAPSHOT`/`LAYER_REPLACE` ล่าสุดของแต่ละเลเยอร์) ไว้ใน RAM เมื่อมี `LAYER_SNAPSHOT` หรือ `LAYER_REPLACE` ใหม่มาจะล้าง buffer ของเลเยอร์นั้นทิ้ง เพื่อให้ผู้ชมที่เข้าห้องทีหลังหรือผู้วาดที่กดเปิด **"ดูอีกฝั่ง"** เห็นภาพตรง 100% แม้ระหว่างลากเส้นต่อเนื่อง
