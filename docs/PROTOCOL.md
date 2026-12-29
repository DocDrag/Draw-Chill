> **English** | [ภาษาไทย](PROTOCOL.th.md)

# PROTOCOL.md — Wire Protocol Specification (Protocol v1)

This document defines the exact message contract between the **Go Server (`server/`)** and the **TypeScript Client (`client/`)**.

- **WebSocket Endpoint:** `GET /ws`
- **Scheme:** Auto-selected from page origin (`http:` → `ws://`, `https:` → `wss://`)
- **Size Limits:** JSON ≤ `8 KB`, Binary/WS Read ≤ `4 MB`
- **Logical Canvas:** `960 × 1200 px` (`4:5` portrait)

---

## 1. JSON Control Messages (Client → Server)

Used for low-frequency control events. Every message is a JSON object with a `type` field:

| `type` | Fields | Rules / Description |
|---|---|---|
| `create_room` | `name?: string` | Creates a new room (6-character code excluding `O/0/I/1`); creator becomes `host` |
| `join_room` | `room_code: string`, `name?: string`, `session_token?: string` | Joins a room; matching `session_token` restores the previous slot/role (Reconnect). Newcomers joining after `lobby` automatically become `spectator` |
| `leave_room` | *(none)* | Leaves immediately (frees drawer slot and transfers `host` right away if host) |
| `select_role` | `role: "drawer1" \| "drawer2" \| "spectator"` | Selects role — allowed only during `lobby` |
| `set_ready` | `ready: boolean` | `drawer1`/`drawer2` only — can cancel ready (`false`) during `lobby` or `countdown` |
| `set_topic` | `topic: string` | `host` only — updates topic in any phase (`lobby`, `countdown`, `drawing`), max 80 chars, never clears canvases |
| `set_peek` | `peeking: boolean` | `drawer1`/`drawer2` only — toggles receiving the opponent's live stream |
| `set_max_participants` | `max_participants: number` | `host` only — sets room cap (`0` = unlimited, or `2..100`). Lowering never kicks current members; reconnects with `session_token` bypass the cap |
| `return_to_lobby` | *(none)* | `host` only — returns everyone to `lobby` and resets ready flags |
| `ping` | `t?: number` | Latency check / server clock offset sync |
| `layer_add` | `layer_id`, `insert_index`, `name` | *(drawing drawer only)* Adds a new layer (max **50** layers, `layer_id` in `1..250`) |
| `layer_delete` | `layer_id` | *(drawing drawer only)* Deletes a layer (must keep at least 1 layer) |
| `layer_reorder` | `layer_ids: number[]` | *(drawing drawer only)* Reorders layers from bottom to top |
| `layer_update` | `layer_id`, `name?`, `visible?`, `opacity?`, `alpha_lock?` | *(drawing drawer only)* Updates name, visibility, opacity (`0..100`), or `alpha_lock` |
| `layer_merge` | `source_id`, `target_id` | *(drawing drawer only)* Merges `source_id` down into `target_id`, followed immediately by `0x11 LAYER_REPLACE` |
| `set_background` | `color: "#RRGGBB"` | *(drawing drawer only)* Changes canvas background color |

---

## 2. JSON Control Messages (Server → Client)

| `type` | Fields | Description |
|---|---|---|
| `hello` | `build_id`, `server_now` | Sent right after WebSocket open for clock sync and automatic page reload if the server binary changed |
| `welcome` | `client_id`, `session_token`, `room_code` | Sent when creating/joining/reconnecting succeeds (store `session_token` in per-tab `sessionStorage`) |
| `room_state` | `room_code`, `host_id`, `topic`, `phase`, `countdown_ends_at`, `max_participants`, `server_now`, `participants[]` | Full room state snapshot for Lobby, participants, capacity (`0` = unlimited), Host role, and online flags |
| `topic_updated` | `topic`, `updated_by` | Live topic update without interrupting strokes |
| `phase_changed` | `phase`, `countdown_ends_at`, `server_now`, `reason?` | Phase transition `lobby` ↔ `countdown` → `drawing` with server timestamp for 3-2-1 countdown |
| `error_msg` | `code`, `message` | Localized Thai error message (`ROOM_NOT_FOUND`, `ROLE_TAKEN`, `INVALID_PHASE`, `FORBIDDEN`, `BAD_REQUEST`, `RATE_LIMITED`, `NOT_IN_ROOM`, `ROOM_FULL`, `SERVER_FULL`) |
| `pong` | `t?`, `server_now` | Reply to `ping` |
| `canvas_meta` | `slot (0\|1)`, `background_color`, `layers[]` | Metadata for `drawer1 (0)` / `drawer2 (1)` ordered bottom-to-top (`{ id, name, visible, opacity: 0..100, alpha_lock }`) |

### `ParticipantDTO`
```json
{
  "id": "c_a1b2c3d4",
  "name": "Drawer 1",
  "role": "drawer1",
  "ready": true,
  "peeking": false,
  "connected": true,
  "is_host": true
}
```

### `phase` and `role` Values
- `phase`: `"lobby"` | `"countdown"` | `"drawing"`
- `role`: `"drawer1"` | `"drawer2"` | `"spectator"`

---

## 3. Binary Frame Layout (Little-Endian)

`byte[0]` is the **Opcode** and `byte[1]` is the **Drawer Slot** (`0 = drawer1`, `1 = drawer2` — verified on the server before zero-copy relay):

| Opcode | Name | Payload Layout |
|---|---|---|
| `0x01` | `STROKE_BEGIN` *(17 bytes)* | `slot(1B)` + `layerId(1B)` + `toolFlags(1B: bit0=0 brush/1 eraser, bit7=alphaLock)` + `brushOrMode(1B: brush 0..4 / eraser 0..1)` + `R,G,B(3B)` + `opacity(1B: 1..255)` + `size(uint16 LE, 2B)` + `seed(uint32 LE, 4B)` + `strokeSeq(uint16 LE, 2B)` |
| `0x02` | `STROKE_POINTS` *(`3 + 5*N` bytes)* | `slot(1B)` + `count(uint8, 1B)` + repeated **5-byte points**: `x(uint16 LE, 2B)` + `y(uint16 LE, 2B)` + `pressure(uint8, 1B)` |
| `0x03` | `STROKE_END` *(2 bytes)* | `slot(1B)` |
| `0x10` | `LAYER_SNAPSHOT` *(`6 + img` bytes)* | `slot(1B)` + `layerId(1B)` + `mime(1B: 0=webp, 1=png)` + `strokeSeq(uint16 LE, 2B)` + `imageBytes(...)` — stored in server RAM only (not relayed to active viewers) |
| `0x11` | `LAYER_REPLACE` *(`6 + img` bytes)* | `slot(1B)` + `layerId(1B)` + `mime(1B: 0=webp, 1=png)` + `strokeSeq(uint16 LE, 2B)` + `imageBytes(...)` — stored in RAM and relayed immediately (Undo/Redo/Clear/Merge/Fill/Shapes/Move) |

### Coordinate Encoding (5 bytes/point, supports off-canvas padding)
- `OFFSET = 512`, `SCALE = 16`
- `encodeCoord(v) = clamp(round((v + 512) * 16), 0, 65535)` (range `-512 .. +3583.9375 px`, precision `0.0625 px`)
- `decodeCoord(u) = (u / 16) - 512`
- `encodePressure(p) = clamp(round(p * 255), 0, 255)`

### Preventing Missing Strokes Around Snapshot Boundaries
- The server retains a **post-snapshot stroke buffer** (binary frames sent after each layer's latest `LAYER_SNAPSHOT`/`LAYER_REPLACE`). Whenever a newer snapshot/replace arrives for that layer, its buffer is pruned. This keeps Late Join, Peek toggle, and F5 drawer restore 100% consistent even mid-stroke.
