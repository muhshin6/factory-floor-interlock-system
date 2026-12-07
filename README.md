# Factory Floor Traffic & Bay Interlock System

A local full-stack software simulation of a factory floor corridor and loading-bay interlock controller built with **Node.js 24 (`node:sqlite`)**, **Express**, and **React + Vite**.

> **Important Disclaimer:** This is a **local software simulation**, not a real PLC or safety-certified industrial control system. Physical hardware safety requires certified PLCs, hardware interlock relays, and redundant sensors.

---

## Setup and run

### Prerequisites
- **Node.js**: `v24.18.0` (Node 24+ required for built-in `node:sqlite`)
- **npm**: `11.16.0` (or npm 10+)
- No MongoDB, PostgreSQL, or Docker required.

### Install
```bash
npm run install:all
```

### Run in Development (two terminals)
Terminal 1 — Backend API & SQLite coordinator (`http://localhost:3000`):
```bash
npm run dev:server
```
Terminal 2 — React + Vite Operator Dashboard (`http://localhost:5000`, proxying `/api` to `:3000`):
```bash
npm run dev:client
```

### Run Tests & Build
Run all unit, SQLite concurrency/crash-recovery, and HTTP integration tests (includes real-time 5s + 2s clearance stopwatch tests, ~19s total):
```bash
npm test
```
Run only pure domain unit tests:
```bash
npm run test:domain
```
Build production frontend bundle:
```bash
npm run build
```

### Storage, Seed Behavior & Docs
- **SQLite file path**: `server/data/interlock.sqlite` (override with `DB_PATH=/path/to/db.sqlite`).
- **Seed behavior**: On a fresh/empty database, startup creates `junction-a` (`Junction A - Main Assembly Bay`) in conservative `ALL_RED` verification mode and preserves all data across restarts.
- **API documentation**: See [docs/API.md](./docs/API.md) for full request/response schemas, error codes, and executable `curl` examples.

---

## 1. Architecture & Concurrency Strategy

### Layered Design
1. **Domain Engine (`server/src/domain/`)**: Pure JavaScript modules (`constants.js`, `validators.js`, `scheduler.js`, `stateMachine.js`) with zero HTTP, SQLite, browser, or wall-clock dependencies. Timestamps (`nowIso`) are injected so every transition is deterministic and unit-testable.
2. **Persistence (`server/src/persistence/`)**: Node 24 `node:sqlite` (`DatabaseSync`) with `WAL` mode, `busy_timeout = 5000`, foreign keys enabled, parameterized prepared statements (`JunctionRepository`), and synchronous `BEGIN IMMEDIATE ... COMMIT` transactions (`withImmediateTransaction`).
3. **Controller Adapter (`server/src/controller/simulatedController.js`)**: Simulates a field PLC supporting `AUTO_ACK`, `MANUAL`, and `OFFLINE` modes. Dispatches commands *after* SQLite commit and posts correlated `ACK`/`NACK`/`OFFLINE` callbacks back into the serialized queue.
4. **Serialized Coordinator (`server/src/services/junctionService.js`)**: Maintains a per-junction Promise queue (`Map<junctionId, Promise>`). Every telemetry event, operator command, controller response, and timer tick for a junction runs sequentially through that junction's queue while independent junctions (`junction-a`, `junction-b`) never block or mutate each other. Errors are caught per task so a rejected event never poisons subsequent queued work.
5. **REST Transport (`server/src/routes/`) & Operator UI (`client/src/`)**: Thin Express routes with centralized validation (`rejectRawSignalFields` blocks direct raw signal writes with `400`) and a React dashboard polling every ~1s with `AbortController` cleanup.

### Single-Process Limitation
Per-junction Promise serialization and in-memory deadline timers assume a **single Node.js backend process**. Running multiple Node worker instances against the same SQLite file without external distributed locking or a shared message broker would cause split-brain timers and racing dispatches.

---

## 2. Scheduling & State Machine

### Core Safety Invariants
1. **No simultaneous opposing greens**: `isSignalPairSafe` enforces that only `{NS: RED, EW: RED}`, `{NS: GREEN|YELLOW, EW: RED}`, or `{NS: RED, EW: GREEN|YELLOW}` are ever valid.
2. **Mandatory clearance sequence**: Switching from `NS_GREEN` to `EW_GREEN` (or vice versa) always traverses `GREEN -> YELLOW (5000ms) -> ALL_RED (2000ms) -> GREEN`.
3. **ACK-confirmed timers**: The 5s yellow and 2s all-red clearance intervals begin *only* when the controller returns a correlated `ACK` confirming the physical signal transition (`yellow_confirmed_at`, `all_red_confirmed_at`), never at command send time. Changing target direction during clearance never shortens active timers.
4. **Desired vs. Actual separation & Fail-Safe**: Clients submit intent only (`VEHICLE_ARRIVED`, `VEHICLE_CLEARED`, `MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`, `CLEAR_FAULT`). Controller `ACK_TIMEOUT` (3000ms), `NACK`, `OFFLINE`, or `SIGNAL_MISMATCH` immediately enters `DEGRADED` (`fault_lockout = true`), requests `ALL_RED` without falsely confirming actual `RED`, and suppresses all green grants until verified recovery.

### Arbitration Priority
`FAULT_LOCKOUT (DEGRADED) > EMERGENCY > MANUAL > AUTOMATIC`

- **Emergency Preemption**: Triggered by active `EMERGENCY` vehicles. Cancels any active manual lease immediately (without skipping ongoing 5s/2s clearance) and serves the deterministic oldest active emergency first (tie-break: `arrived_at` -> `sequence_no` -> `vehicle_id` -> `NS`).
- **Manual Override**: `MANUAL_GREEN_REQUEST` grants a 30-second lease (`MANUAL_LEASE_MS = 30000`). Opposite-direction requests while active fail with `409 MANUAL_CONFLICT`. Expiry is processed as a serialized tick returning to `AUTOMATIC`.
- **Automatic Scoring Formula**:
  $$\text{Score}(d) = \text{count}(d) + \sum_{v \in Q_d} W(v) + \frac{\text{oldestWaitSeconds}(d)}{5} + B_{\text{starve}}(d)$$
  - Weights $W$: `TRUCK = 6`, `FORKLIFT = 3`, `EMPLOYEE_VEHICLE = 1` (`EMERGENCY` bypasses scoring via preemption).
  - Starvation boost $B_{\text{starve}}$: `+20` once `oldestWaitSeconds >= 60s`.
  - Anti-oscillation & fairness: `MIN_GREEN_MS = 5000ms`, `MAX_GREEN_MS = 25000ms` (forces switch when opposing queue is waiting), strict `>` comparison during active green (ties hold current green), and deterministic tie-break on `IDLE_ALL_RED` (longest wait, then alternate from `last_green_direction`).

---

## 3. Crash Recovery Protocol

- **Persisted in SQLite**: Junction state snapshots (`desired_signals`, `mode`, `fault_lockout`, `revision`, etc.), `active_vehicles` membership, monotonic `vehicle_sequences` watermarks, deduplicated `processed_events` IDs, and append-only `audit_logs`.
- **On Restart (`recoverFromRestart`)**:
  - Preserves active vehicle queues, sequence numbers, and immutable audit history.
  - Invalidates stale `pending_command` entries, stale clearance timers, and stale manual leases (never replays a pre-crash `GREEN`).
  - Sets `actual_signals = { NS: "UNKNOWN", EW: "UNKNOWN" }`, `desired_signals = { NS: "RED", EW: "RED" }`, enters `DEGRADED` (`STARTUP_RECOVERY` or preserved hardware fault), and logs `STARTUP_RECOVERY_INITIATED`.
  - Dispatches an `ALL_RED` command to the controller. Automatic scheduling resumes only after controller `ACK` confirms `ALL_RED` and a fresh `2000ms` clearance interval elapses (while hardware faults like `NACK`/`OFFLINE`/`ACK_TIMEOUT` also require explicit operator `CLEAR_FAULT`).

---

## 4. Assumptions / Questions / Requirement Issues

- **Sequence Scope**: Vehicle `sequence_no` is tracked per `(junction_id, vehicle_id)` and must strictly increase (`sequence_no > last_sequence_no`). Sequence gaps (e.g., `1 -> 3`) are accepted as newer telemetry and flagged with `sequence_gap: true` in both API responses and audit logs; `<= last_sequence_no` is rejected with `409 STALE_SEQUENCE`.
- **Ambiguous Bay Wording**: Treated each junction as a two-axis (`NS` corridor vs. `EW` loading bay) interlock where `NORTH`/`SOUTH` map to `NS` and `EAST`/`WEST` map to `EW`. Multi-bay sub-lanes within one axis are modeled as queued vehicles in that axis rather than independent sub-lights.
- **Simulated Controller**: Because no physical PLC exists, controller `ACK`/`NACK`/`OFFLINE`/delay behavior is simulated via `SimulatedController` and `POST /api/controller/ack`.
- **Fault Recovery Policy**: Startup recovery clears automatically after confirmed `ALL_RED` + 2s clearance; hardware/controller faults (`NACK`, `OFFLINE`, `ACK_TIMEOUT`, `SIGNAL_MISMATCH`) remain locked out until controller connectivity is restored, `ALL_RED` is ACKed for >= 2s, and an operator sends `CLEAR_FAULT`.

---

## 5. Implementation Status & Next Steps

### Verification Summary (`npm test` & `npm run build` executed on latest code)
- **Backend Automated Tests (`npm test`)**: **11 / 11 PASSED** (`duration_ms ~18964`)
  - `server/tests/domain.test.js`: 6 / 6 passed (S1 injected clock, S3/S4 timeout/NACK/stale ACK, S5 emergency during manual/clearance, E2/E4 stale sequence/unknown clearance/manual conflict & expiry, E5 starvation & tie-break, P1/P2 domain restart recovery).
  - `server/tests/persistence.test.js`: 2 / 2 passed (E1 5x simultaneous duplicate race + conflict, E3 5 parallel distinct events, P1/P2 real SQLite file restart mid-transition, P3 multi-junction isolation).
  - `server/tests/api.test.js`: 2 / 2 passed (S1 real-time ~7.6s 5s+2s stopwatch trace over HTTP, S2 raw signal rejection, S3/S4 delayed late ACK + NACK + `CLEAR_FAULT` recovery, E1/E2/E3/E4 over HTTP, P3 dynamic junction B creation, A1 history filters).
  - `server/tests/vercelEntry.test.js`: 1 / 1 passed (Vercel serverless entry serves `/api` and normalizes Vercel-stripped path prefixes).
- **Frontend Production Build (`npm run build`)**: **PASSED** (`vite build` succeeded in `761ms`, 35 modules transformed).
- **Live Deployment (Vercel)**: **DEPLOYED** — `vercel deploy --prod` -> `READY`; production URL `https://factory-floor-interlock-system.vercel.app` (frontend + `/api/*` serverless backend both return HTTP 200; cold-start `DEGRADED` flash auto-recovers to `AUTOMATIC`/`IDLE_ALL_RED`).
- **Interactive Browser Smoke Tests (`U1–U4`)**: **NOT RUN** — the automated browser tool could not attach to Chrome because Chrome remote debugging (`DevToolsActivePort`) was not active on the host machine.

### Acceptance Checklist
| ID | Status | Evidence |
|---|---|---|
| S1 | **Verified** | `domain.test.js` (injected clock) & `api.test.js` (real-clock >7s trace) |
| S2 | **Verified** | `api.test.js` (`400 RAW_SIGNAL_WRITE_FORBIDDEN` on `/commands` & `/telemetry/events`) |
| S3 | **Verified** | `domain.test.js` & `api.test.js` (`ACK_TIMEOUT` -> `DEGRADED`, `UNKNOWN` actual) |
| S4 | **Verified** | `domain.test.js` & `api.test.js` (`NACK`, late `delay_ms` ACK, `409 STALE_OR_UNKNOWN_COMMAND_ID`, `CLEAR_FAULT`) |
| S5 | **Verified** | `domain.test.js` (emergency cancels manual lease without shortening 5s/2s timers) |
| E1 | **Verified** | `persistence.test.js` & `api.test.js` (5x simultaneous duplicate -> 1 accepted, 4 ignored; altered payload -> `409`) |
| E2 | **Verified** | `domain.test.js` & `api.test.js` (stale sequence, unknown clearance -> `409`, no negative queue) |
| E3 | **Verified** | `persistence.test.js` & `api.test.js` (4–5 parallel arrivals serialized cleanly) |
| E4 | **Verified** | `domain.test.js` & `api.test.js` (`409 MANUAL_CONFLICT`, 30s lease expiry, `RETURN_TO_AUTOMATIC`) |
| E5 | **Verified** | `domain.test.js` (`computeDirectionScore` aging + 60s starvation boost `+20`) |
| P1 | **Verified** | `persistence.test.js` (SQLite file reopen preserves queues & history, no stale green replay) |
| P2 | **Verified** | `persistence.test.js` (mid-transition `CLEARING_YELLOW` crash recovery -> `UNKNOWN` + fresh 2s `ALL_RED`) |
| P3 | **Verified** | `persistence.test.js` & `api.test.js` (`junction-b` isolated from `junction-a`) |
| A1 | **Verified** | `api.test.js` (`event_type`, `direction` filters, append-only ordering) |
| U1–U4 | **Not Run** | Browser tool blocked by missing Chrome `DevToolsActivePort`; manual UI check pending |

### Next Steps
1. Run `npm run dev:server` and `npm run dev:client`, open `http://localhost:5000` in Chrome/Edge, and manually verify U1–U4 (live polling, error/stale banner on server stop, junction switching + burst stress test, and mobile responsive width).
2. Review `git status` before creating a public GitHub commit (ensure no `.env`, `server/data/`, or private PDFs are tracked).

---

## 6. AI / Tool Usage

- Built with **Antigravity** (AI coding assistant) using the provided `Factory_Interlock_Starter_Kit` instructions, skill guides (`.agents/skills/`), and requirement/acceptance templates (`docs/`).
- Code, SQLite schema, REST routes, React components, and test suites were generated and iteratively debugged by running `node --test` and `vite build` locally against real SQLite files and a live local Express HTTP server.
- All automated backend tests (11/11) and frontend Vite production build passed after final edits; interactive browser smoke tests (`U1–U4`) remain unexecuted due to Chrome remote debugging unavailability and require manual verification before submission.
- **Deployment tooling**: Vercel CLI (`vercel login` / `vercel link` / `vercel deploy --prod`) and the Vercel REST API were used to fix the project's Framework Preset (`express` -> `other`), deploy the serverless backend (`api/index.js`) + static frontend, and verify live endpoints with scripted HTTP checks.

