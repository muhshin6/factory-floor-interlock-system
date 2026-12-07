# Factory Floor Traffic & Bay Interlock System
[Describe the implemented simulation and limitations.]
## Setup and run
[Node version, actual install/dev/test/build commands, ports, DB path, seed behavior, clean startup, API docs link.]
## 1. Architecture & Concurrency Strategy
[Layers, event flow, serialized per-junction queue, transactions, single-process limitation.]
## 2. Scheduling & State Machine
[Exact implemented formula, units, tie-break, starvation handling, ACK-confirmed timing, modes, emergency/manual arbitration and expiry.]
## 3. Crash Recovery Protocol
[What persists, mid-transition restart behavior, confirmed red, unknown actual state, limitations.]
## 4. Assumptions / Questions / Requirement Issues
[Sequence scope, controller simulation, fault recovery, ambiguous bay wording, other trade-offs. No unsupported claims.]
## 5. Implementation Status & Next Steps
[Verified / partial / not implemented; actual test evidence, known failures, next steps.]
## 6. AI / Tool Usage
[Actual use of Antigravity, model/tools if known, starter kit, generated code, manual reviews/tests and remaining limitations.]
