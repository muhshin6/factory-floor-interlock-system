# Factory Floor Traffic & Bay Interlock — REST API Contract

**Base URLs**

| Environment | Base URL |
|---|---|
| Local development | `http://localhost:3000/api` |
| Production (Vercel) | `https://factory-floor-interlock-system.vercel.app/api` |

All timestamps are ISO-8601 strings (UTC recommended, e.g. `2026-12-06T14:00:00.000Z`).
All state-changing routes execute through the serialized per-junction queue and never allow clients to directly write signal lights (`RED`/`YELLOW`/`GREEN`).

### Endpoint Summary

| # | Method | Path | Purpose |
|---|---|---|---|
| 1 | GET | `/api/health` | Server + SQLite health check |
| 2 | GET | `/api/junctions` | List all junctions (summary state) |
| 3 | POST | `/api/junctions` | Create a new junction dynamically |
| 4 | GET | `/api/junctions/:id` | Full snapshot for one junction |
| 5 | POST | `/api/telemetry/events` | Ingest `VEHICLE_ARRIVED` / `VEHICLE_CLEARED` telemetry |
| 6 | POST | `/api/junctions/:id/commands` | Operator intents (manual green / return to auto / clear fault) |
| 7 | POST | `/api/controller/mode` | Configure simulated PLC response mode |
| 8 | POST | `/api/controller/ack` | Deliver simulated `ACK` / `NACK` / `OFFLINE` |
| 9 | GET | `/api/junctions/:id/history` | Append-only audit history (filterable, paginated) |

### Standard Error Envelope

All error responses share one shape:

```json
{ "error": "ERROR_CODE", "message": "Human-readable description", "details": ["optional field-level details"] }
```

| HTTP | Codes | When |
|---|---|---|
| 400 | `MALFORMED_JSON` | Body is not valid JSON |
| 400 | `RAW_SIGNAL_WRITE_FORBIDDEN` | Client attempted to write raw signal colors (`signals`, `desired_signals`, `actual_signals`, ...) |
| 400 | validation codes | Invalid field type/enum/range (see each endpoint) |
| 404 | `NOT_FOUND`, `JUNCTION_NOT_FOUND` | Unknown API path or junction `id` |
| 409 | endpoint-specific codes (e.g. `STALE_SEQUENCE`, `MANUAL_CONFLICT`) | State conflicts — see each endpoint |
| 413 | `PAYLOAD_TOO_LARGE` | Request body exceeds the 64 KB limit |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected server failure (details in server logs) |

Request and response bodies are `application/json` (UTF-8). CORS allows `GET`/`POST` from the dashboard origin (`http://localhost:5000` locally; the Vercel deployment serves UI and API from the same origin, so no CORS header is needed there).

---

## 1. Health Check

### `GET /api/health`
Returns server and SQLite health status.

**Response `200 OK`**
```json
{
  "status": "ok",
  "database": "connected",
  "timestamp": "2026-12-06T14:00:00.000Z"
}
```

---

## 2. Junctions

### `GET /api/junctions`
Lists all junctions with summary state, desired/actual signals, queue counts, mode, and controller status.

**Response `200 OK`**
```json
{
  "junctions": [
    {
      "id": "junction-a",
      "name": "Junction A - Main Assembly Bay",
      "desired_signals": { "NS": "RED", "EW": "RED" },
      "actual_signals": { "NS": "RED", "EW": "RED" },
      "mode": "AUTOMATIC",
      "fault_lockout": false,
      "fault_reason": null,
      "phase_state": "IDLE_ALL_RED",
      "active_direction": null,
      "target_direction": null,
      "queues": { "NS": [], "EW": [] },
      "queue_counts": { "NS": 0, "EW": 0 },
      "pending_command": null,
      "manual_lease": null,
      "controller": {
        "response_mode": "AUTO_ACK",
        "auto_delay_ms": 20,
        "status": "ONLINE"
      },
      "revision": 2,
      "updated_at": "2026-12-06T14:00:02.000Z"
    }
  ]
}
```

### `POST /api/junctions`
Creates a new independent junction dynamically. New junctions start in conservative `ALL_RED` recovery until controller confirmation and 2s clearance.

**Request Body**
```json
{
  "id": "junction-b",
  "name": "Junction B - Loading Dock"
}
```
- `id`: required string matching `^[a-zA-Z0-9_-]{2,40}$`
- `name`: required non-empty string (2–100 chars)

**Responses**
- `201 Created`: `{ "junction": { ... } }`
- `400 Bad Request`: invalid `id` or `name`
- `409 Conflict`: `{ "error": "JUNCTION_ALREADY_EXISTS", "message": "..." }`

### `GET /api/junctions/:id`
Returns full snapshot for a single junction, including active vehicles, timing deadlines, scores, and controller status.

**Responses**
- `200 OK`: `{ "junction": { ... }, "scoring": { "NS": {...}, "EW": {...} } }`
- `404 Not Found`: `{ "error": "JUNCTION_NOT_FOUND", "message": "..." }`

---

## 3. Telemetry Ingestion

### `POST /api/telemetry/events`
Ingests `VEHICLE_ARRIVED` or `VEHICLE_CLEARED` telemetry events. Idempotent by `(junction_id, event_id)`; monotonically tracks `sequence_no` per `(junction_id, vehicle_id)`.

**Request Body**
```json
{
  "event_id": "evt-1001",
  "junction_id": "junction-a",
  "event_type": "VEHICLE_ARRIVED",
  "vehicle_id": "TRK-01",
  "vehicle_type": "TRUCK",
  "direction": "NORTH",
  "sequence_no": 1,
  "timestamp": "2026-12-06T14:00:05.000Z"
}
```

**Validation Rules**
- `event_id`: non-empty string (max 80 chars)
- `junction_id`: existing junction ID
- `event_type`: `"VEHICLE_ARRIVED"` or `"VEHICLE_CLEARED"`
- `vehicle_id`: non-empty string (max 60 chars)
- `vehicle_type`: `"EMERGENCY" | "TRUCK" | "FORKLIFT" | "EMPLOYEE_VEHICLE"`
- `direction`: `"NORTH" | "SOUTH" | "NS" | "EAST" | "WEST" | "EW"` (normalized to `"NS"` or `"EW"`)
- `sequence_no`: positive integer (`>= 1`)
- `timestamp`: valid ISO-8601 timestamp string
- Rejects raw signal payloads (e.g. `signals`, `desired_signals`, `actual_signals`, `light`, `color`) with `400 Bad Request`.

**Responses**
- `200 OK` (accepted or identical duplicate):
  ```json
  {
    "status": "ACCEPTED",
    "duplicate": false,
    "sequence_gap": false,
    "junction": { ... }
  }
  ```
  For identical duplicate `event_id`: `{ "status": "DUPLICATE_IGNORED", "duplicate": true, "junction": { ... } }`
- `400 Bad Request`: malformed payload, invalid enum, raw signal fields rejected
- `404 Not Found`: `junction_id` does not exist
- `409 Conflict`:
  - `EVENT_ID_CONFLICT`: same `event_id` reused with different payload
  - `STALE_SEQUENCE`: `sequence_no <= last_sequence_no` for `(junction_id, vehicle_id)`
  - `VEHICLE_ALREADY_ACTIVE`: `VEHICLE_ARRIVED` for vehicle already in queue
  - `VEHICLE_NOT_ACTIVE`: `VEHICLE_CLEARED` for vehicle not in queue (prevents negative queue)
  - `VEHICLE_METADATA_MISMATCH`: `VEHICLE_CLEARED` direction/type does not match active record

---

## 4. Operator Commands

### `POST /api/junctions/:id/commands`
Submits an operator intent command. Never writes raw signal colors directly.

**Request Body**
```json
{
  "command": "MANUAL_GREEN_REQUEST",
  "direction": "EW",
  "operator_id": "op-1"
}
```
Supported `command` values:
1. `MANUAL_GREEN_REQUEST`: requires `direction` (`NORTH|SOUTH|NS|EAST|WEST|EW`). Requests 30-second manual lease.
2. `RETURN_TO_AUTOMATIC`: releases active manual lease and returns to `AUTOMATIC` mode.
3. `CLEAR_FAULT`: attempts recovery from `FAULT_LOCKOUT` (`DEGRADED`) only if controller is reachable and `ALL_RED` has been ACK-confirmed for >= 2000ms.

**Responses**
- `200 OK`: `{ "status": "ACCEPTED", "junction": { ... } }`
- `400 Bad Request`: invalid command, missing direction, or forbidden raw signal fields (`signals`, `desired_signals`, `actual_signals`, `state`)
- `404 Not Found`: junction not found
- `409 Conflict`:
  - `FAULT_LOCKOUT`: manual green blocked while degraded/faulted
  - `EMERGENCY_ACTIVE`: manual green blocked while emergency preemption is active
  - `MANUAL_CONFLICT`: opposite-direction manual lease is currently active
  - `RECOVERY_NOT_READY`: `CLEAR_FAULT` attempted before `ALL_RED` is ACK-confirmed for >= 2000ms

---

## 5. Controller Simulation & ACK

### `POST /api/controller/mode`
Configures the simulated PLC controller behavior for a junction (for testing manual ACKs, NACKs, delays, and offline faults).

**Request Body**
```json
{
  "junction_id": "junction-a",
  "response_mode": "MANUAL",
  "auto_delay_ms": 20
}
```
- `response_mode`: `"AUTO_ACK" | "MANUAL" | "OFFLINE"`
- `auto_delay_ms`: integer `0..10000` (optional, default `20`)

**Responses**
- `200 OK`: `{ "junction_id": "junction-a", "controller": { "response_mode": "MANUAL", "auto_delay_ms": 20 }, "junction": { ... } }`
- `400 Bad Request` / `404 Not Found`

### `POST /api/controller/ack`
Delivers a simulated controller response (`ACK`, `NACK`, or `OFFLINE`) for a correlated `command_id`. Supports optional `delay_ms` to simulate slow/late responses.

**Request Body**
```json
{
  "junction_id": "junction-a",
  "command_id": "cmd-junction-a-3",
  "status": "ACK",
  "actual_signals": { "NS": "YELLOW", "EW": "RED" },
  "delay_ms": 0
}
```
- `status`: `"ACK" | "NACK" | "OFFLINE"`
- `actual_signals`: `{ "NS": "RED|YELLOW|GREEN", "EW": "RED|YELLOW|GREEN" }` (required for `ACK`)
- `delay_ms`: optional integer `0..30000` (when `> 0`, schedules delivery asynchronously and returns `202 Accepted`)

**Responses**
- `200 OK`: `{ "applied": true, "junction": { ... } }`
- `202 Accepted`: `{ "scheduled": true, "deliver_in_ms": 4000, "junction_id": "junction-a", "command_id": "..." }`
- `400 Bad Request`: malformed payload or unsafe signal pair
- `404 Not Found`: junction not found
- `409 Conflict`: `{ "applied": false, "error": "STALE_OR_UNKNOWN_COMMAND_ID", "junction": { ... } }` (audited as `STALE_ACK_IGNORED`; state unchanged)

---

## 6. Immutable Audit History

### `GET /api/junctions/:id/history`
Returns append-only audit log entries for a junction, newest first, with optional filters and bounded pagination.

**Query Parameters**
- `event_type`: optional filter on `event_category` or `event_name` (e.g. `TELEMETRY`, `FAULT`, `PHASE`, `VEHICLE_ARRIVED`)
- `direction`: optional `NS | EW | ALL`
- `mode`: optional `AUTOMATIC | MANUAL | EMERGENCY | DEGRADED`
- `limit`: integer `1..200` (default `50`)
- `offset`: integer `>= 0` (default `0`)

**Response `200 OK`**
```json
{
  "junction_id": "junction-a",
  "total": 12,
  "limit": 50,
  "offset": 0,
  "items": [
    {
      "id": 12,
      "junction_id": "junction-a",
      "event_category": "PHASE",
      "event_name": "GREEN_CONFIRMED",
      "direction": "NS",
      "mode": "AUTOMATIC",
      "revision": 5,
      "details": { "actual_signals": { "NS": "GREEN", "EW": "RED" } },
      "created_at": "2026-12-06T14:00:07.050Z"
    }
  ]
}
```


---

## 7. Executable API Examples (`curl`)

Examples use the local base URL. For production, replace the host with `https://factory-floor-interlock-system.vercel.app` (e.g. `curl -s https://factory-floor-interlock-system.vercel.app/api/health`).

### Health Check
```bash
curl -s http://localhost:3000/api/health
```

### Create a New Junction (`junction-b`)
```bash
curl -s -X POST http://localhost:3000/api/junctions \
  -H "Content-Type: application/json" \
  -d '{"id":"junction-b","name":"Junction B - Loading Dock"}'
```

### Send Vehicle Arrival Telemetry
```bash
curl -s -X POST http://localhost:3000/api/telemetry/events \
  -H "Content-Type: application/json" \
  -d '{
    "event_id": "evt-demo-1",
    "junction_id": "junction-a",
    "event_type": "VEHICLE_ARRIVED",
    "vehicle_id": "TRK-42",
    "vehicle_type": "TRUCK",
    "direction": "NORTH",
    "sequence_no": 1,
    "timestamp": "2026-12-06T14:00:00.000Z"
  }'
```

### Request Manual Green Lease (30s)
```bash
curl -s -X POST http://localhost:3000/api/junctions/junction-a/commands \
  -H "Content-Type: application/json" \
  -d '{"command":"MANUAL_GREEN_REQUEST","direction":"EW"}'
```

### Return to Automatic Mode
```bash
curl -s -X POST http://localhost:3000/api/junctions/junction-a/commands \
  -H "Content-Type: application/json" \
  -d '{"command":"RETURN_TO_AUTOMATIC"}'
```

### Switch Controller to Manual Response Mode & Inject NACK
```bash
curl -s -X POST http://localhost:3000/api/controller/mode \
  -H "Content-Type: application/json" \
  -d '{"junction_id":"junction-a","response_mode":"MANUAL"}'

curl -s -X POST http://localhost:3000/api/controller/ack \
  -H "Content-Type: application/json" \
  -d '{"junction_id":"junction-a","command_id":"cmd-junction-a-5","status":"NACK"}'
```

### Query Filtered Audit History
```bash
curl -s "http://localhost:3000/api/junctions/junction-a/history?event_type=FAULT&direction=ALL&limit=20&offset=0"
```
