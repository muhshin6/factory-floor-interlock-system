# Progress log
Status: Backend core, persistence, REST API, React dashboard, and documentation complete; automated backend tests (11/11) and Vite build pass; live on Vercel at https://factory-floor-interlock-system.vercel.app; browser UI smoke test (U1–U4) not run (Chrome remote debugging unavailable).

| Milestone | State | Test command/result | Next action |
|---|---|---|---|
| Plan + API contract | Done | `node -v` -> `v24.18.0`; `npm -v` -> `11.16.0`; `node:sqlite` verified | Done |
| Pure domain | Done | `npm --prefix server run test:domain` -> 6/6 passed | Done |
| Persistence + controller | Done | `node --test server/tests/persistence.test.js` -> 2/2 passed | Done |
| REST API | Done | `npm test` -> 10/10 passed (~19.0s incl. real-time S1 5s+2s & S3/S4 late ACK + recovery) | Done |
| Dashboard | Partial (build verified, browser smoke NOT RUN) | `npm run build` -> passed in 698ms; browser subagent failed (`DevToolsActivePort` missing) | User manual browser verification of U1–U4 at `http://localhost:5000` |
| Submission review | Done (awaiting user review) | `README.md` (6 mandatory sections), `docs/API.md`, `.gitignore` updated | User review before `git commit` / `git push` |
| Vercel deployment | Done (live) | `vercel deploy --prod` (CLI 68.6.0) -> READY; `https://factory-floor-interlock-system.vercel.app` returns 200 for `/` and `/api/junctions`; junction recovers cold-start DEGRADED -> AUTOMATIC/IDLE_ALL_RED; `npm test` 11/11, `npm run build` passed. Root causes fixed: project Framework Preset was `express` (builder demanded `app.js` in `client/dist`) -> set to Other via Vercel API; duplicate `install:all` script removed from `server/package.json` (ENOENT `server/server/package.json` from wrong install cwd) | Monitor cold-start DEGRADED flash (documented, ephemeral `/tmp` SQLite); pushes to `main` auto-deploy via GitHub integration |

## Decisions and blockers
- **Passed after latest edits**: `npm test` (11/11 tests in `domain.test.js`, `persistence.test.js`, `api.test.js`, `vercelEntry.test.js`) and `npm run build` (`vite build` 35 modules, 761ms).
- **Blocker on automated UI smoke test**: Chrome DevTools connection failed (`Could not find DevToolsActivePort`), so U1–U4 are honestly recorded as `NOT RUN` until manually verified by the user in a browser.
- **Recovery fix verified**: Updated `JunctionService.setControllerMode` so restoring `AUTO_ACK` dispatches any pending `ALL_RED` command awaiting ACK, enabling full HTTP fault-recovery flow verified by `api.test.js`.
