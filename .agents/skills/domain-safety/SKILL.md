---
name: domain-safety
description: Implements and tests traffic state machine, safe phase transitions, scheduling, emergency and manual arbitration.
---

# Domain Safety

Implement a pure JavaScript domain engine, independent of HTTP, SQL, browser and real time. Inject clock or pass timestamps and return next state + effects. Model NS/EW phases, all-red, yellow, modes, queues, controller pending IDs and deadlines. Validate all desired/actual combinations; never issue conflicting greens or direct green-to-green. Every normal phase change waits for ACK-confirmed yellow 5s and all-red 2s. Do not shorten timers on emergency or manual requests. Correlate ACKs; ignore/audit stale messages; on timeout/NACK/OFFLINE/unexpected reported signals mark degraded, request red, suppress green until confirmed recovery. Never synthesize actual signals. Implement deterministic scheduler, max green, tie break, aging, emergency priority and manual lease policies in docs/REQUIREMENTS.md. Queue processing must be idempotent by event identity and vehicle membership. Test fake-clock timing, arbitration, conflicts and starvation. Fault recovery is a simulation only; no physical-control claims.
