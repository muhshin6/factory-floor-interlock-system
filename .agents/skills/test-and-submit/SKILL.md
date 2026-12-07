---
name: test-and-submit
description: Runs acceptance tests, verifies build, and prepares honest README and API submission.
---

# Test And Submit

Follow docs/ACCEPTANCE_TESTS.md. Run node:test/unit/integration tests, npm build and a real browser smoke test if available. Verify the 5s + 2s interval using injected time AND one actual timed manual run; never shorten production constants for testing. Check no conflicting greens across traces, duplicate and out-of-order telemetry, clear unknown vehicle, simultaneous requests, emergency during manual, expiry, stale/delayed ACK, fault lockout, restart mid-transition and separate junctions. Record exact commands, outputs and unrun items in docs/PROGRESS.md. Do not change tests to hide bugs or mark unexecuted checks passed. Prepare docs/API.md with executable examples; README with setup and all six mandatory sections; include AI usage truthfully. Remove secrets, node_modules, logs and local DB artifacts from git tracking; keep lockfiles and migration/init scripts. Ask user to review source, run commands and check repository access; never publish/submit on their behalf. Clearly mark verified/partial/not implemented and limitations. Explain key code paths in Bangla for interview preparation.
