# AGENTS.md

Local full-stack simulation of a factory floor traffic & bay interlock (assessment project). Node 24 (`node:sqlite`) + Express backend, React + Vite frontend. Not safety-certified software; no Docker/Postgres/Mongo.

## Commands

- `npm run install:all` first. Root `package.json` has **no dependencies** and no lockfile — it only delegates scripts. Installs are separate per `server/` and `client/` (independent lockfiles, not npm workspaces).
- `npm run dev:server` → API on **http://localhost:3000** (`server/src/index.js`, `PORT` env overrides).
- `npm run dev:client` → Vite on **http://localhost:5000**, proxies `/api` → `:3000` (`client/vite.config.js`).
- `npm test` → server tests only: `node --test tests/*.test.js`, **~19s wall clock** (real 5s+2s clearance waits). `client` has no test script.
- `npm run test:domain` → fast pure-domain subset.
- Single file: `node --test server/tests/api.test.js` from repo root (or `node --test tests/api.test.js` inside `server/`).
- `npm run build` → `vite build`, output `client/dist/`.

There is **no lint, typecheck, formatter, or CI config**. Verification = `npm test` + `npm run build`.

## Ports: trust code over docs

`README.md`, `docs/API.md` curl examples, and `docs/PROGRESS.md` say API `:3001` / dashboard `:5173` — **stale**. The code says: server defaults to **3000**, Vite serves **5000** and proxies to 3000, Express CORS allows only `localhost:5000`. Use 3000/5000; correct the docs if you touch them.

## Layout & entrypoints

- `server/src/domain/` — pure engine (state machine, scheduler, validators). No HTTP/SQLite/wall-clock dependencies; `nowIso` is injected. Keep it I/O-free.
- `server/src/services/junctionService.js` — serialized per-junction Promise queue: every telemetry event, command, ACK, and timer tick for a junction runs through it. **Single-process assumption** — never run two Node processes against one DB.
- `server/src/persistence/` — `node:sqlite` DatabaseSync, WAL, `BEGIN IMMEDIATE` transactions. `server/src/controller/simulatedController.js` fakes the PLC (ACK/NACK/OFFLINE).
- `server/src/routes/` — Express; `rejectRawSignalFields` blocks clients writing raw signals with `400`.
- `server/src/index.js` wires DB → repo → controller → service → `createApp()`. Tests build the same stack themselves and listen on port 0 with temp DBs.
- `client/src/` — React dashboard polling `/api` ~1s with AbortController; API client in `src/api/interlockApi.js` (`VITE_API_BASE` overrides the `/api` base).

## Safety invariants (tests enforce these; do not break)

Details in `docs/REQUIREMENTS.md` and README §2:

- No simultaneous NS+EW green; switching always traverses GREEN → YELLOW (5s) → ALL_RED (2s) → GREEN.
- Clearance timers start only on controller-ACK-confirmed transitions, never at command send. Never fake ACKs or shorten production constants to make tests pass.
- Clients send intents only (`VEHICLE_ARRIVED`, `MANUAL_GREEN_REQUEST`, ...), never actual signals; desired ≠ actual.
- ACK_TIMEOUT / NACK / OFFLINE / SIGNAL_MISMATCH → `DEGRADED` + `fault_lockout` + request ALL_RED; green suppressed until operator `CLEAR_FAULT`.
- Arbitration: `FAULT_LOCKOUT > EMERGENCY > MANUAL > AUTOMATIC`.

## Testing quirks

- `api.test.js` uses **real wall clock** (2.2s+ startup wait, ~7.6s transition trace) — the ~19s runtime is expected, not a hang.
- Tests create/delete temp SQLite dirs (`fs.mkdtempSync`) and never touch `server/data/`. `domain.test.js` uses an injected clock (fast, deterministic).

## Storage & runtime gotchas

- DB file: `server/data/interlock.sqlite` (gitignored; `DB_PATH` env overrides). Fresh/empty DB seeds `junction-a` in ALL_RED; data persists across restarts.
- If `client/dist/index.html` exists, Express serves the built dashboard at `/`; otherwise `/` returns a JSON API index. So `npm run build` changes what `GET /` returns.

## Deployment (Vercel)

- `vercel.json` + `api/index.js`: the client builds to `client/dist` (served statically); only `/api/*` is rewritten to the `api/index.js` serverless function. Build/install commands run from the root scripts.
- The function entry lazily builds the full stack once per instance and exports the Express app as the `(req, res)` handler — never call `listen()` there, and it must keep a **default-exported function** (a factory like `createApp` is not a valid handler — that was the original `FUNCTION_INVOCATION_FAILED`).
- Root `package.json` has `"type": "module"` (the `api/` entry needs ESM) and `engines: { "node": "24.x" }` (`node:sqlite`) — keep both in sync with the serverless runtime.
- Serverless caveats: SQLite lives at `/tmp/interlock.sqlite` (deploy FS is read-only, `DB_PATH` overrides); state exists per warm instance only, so cold starts flash a brief DEGRADED recovery and concurrent requests can hit different instances (split-brain). The single-process design in README §1 does not hold across instances.

## Instruction sources & workflow

- Load the six project skills from `.agents/skills/*/SKILL.md` (assessment-planning, domain-safety, sqlite-concurrency, rest-controller, operator-dashboard, test-and-submit) — they define required coverage and quality gates.
- Feature/acceptance source of truth: `docs/REQUIREMENTS.md`, `docs/ACCEPTANCE_TESTS.md`. API examples: `docs/API.md`.
- Record milestone evidence (exact command + honest result, including NOT RUN items) in `docs/PROGRESS.md`; never claim unexecuted tests passed.
- Code and docs in English; explanations to the user in Bangla (`MASTER_PROMPT.md`). Don't add auth/deploy/MQTT/new deps unless asked. Before any public commit: `git status` — `.gitignore` already excludes `server/data/`, `dist/`, `.env`, `*.pdf`; the user reviews and pushes, never the agent.
