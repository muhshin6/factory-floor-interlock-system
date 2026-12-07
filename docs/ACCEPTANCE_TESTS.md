# Acceptance tests — record actual evidence, not predictions
Use unit tests with injected clock, temporary file DB for integration and actual UI/API smoke tests. All checks below start NOT RUN.

| ID | Scenario | Expected |
|---|---|---|
| S1 | NS green, request EW | No overlapping greens; yellow ACK + >=5s, red ACK + >=2s before new green |
| S2 | Direct state payload | Rejected; state unchanged |
| S3 | Send without ACK | Actual unchanged/unknown; timeout degrades; green lockout |
| S4 | NACK, OFFLINE, mismatched or late ACK | Degraded for faults; stale ACK cannot mutate newer state; request red without falsely confirming it |
| S5 | Emergency during manual/clearance | Emergency priority, manual canceled per policy; no shortened clearance |
| E1 | Duplicate ID, simultaneous duplicate | One effect, one accepted identity; conflicting reuse rejected |
| E2 | Stale sequence, malformed input, unknown clearance | Documented safe rejection/no-op; no negative queue |
| E3 | 4–5 parallel distinct events | Consistent vehicle membership and audit; no race; no conflicting greens |
| E4 | Manual conflict and expiry | Documented rejection/expiry/return to auto; safe transitions |
| E5 | Long wait and equal phase score | Aging affects choice; reproducible tie-break, no oscillation |
| P1 | Restart file DB | Queues and history preserved; no stale green replay; conservative recovery |
| P2 | Kill mid-transition | Persisted state recovered; fresh confirmed-red clearance before green |
| P3 | Create B, mutate A | Independent state, no hardcoded A |
| A1 | History filters | Correct event/direction/mode results; append-only |
| U1 | Dashboard live update | Actual vs desired separately shown; valid controls hit real API |
| U2 | Offline/rejected request | Error/stale indication; loading resolves; no false success |
| U3 | Switch junction + concurrent stress | Real network calls; correct junction and visible results |
| U4 | Responsive layout | Usable at phone and desktop widths |

Minimum submission gate: S1–S5 and E1–E3 plus persistence and a working API/UI core. If a safety check fails, disable unsafe operation and document it; do not present the build as safe. List actual test commands and pass/fail/not run for every row. For real 5s/2s timing use a stopwatch or timestamped trace; unit tests may use fake clock. Verify a fresh install using README. No fabrication of output.
