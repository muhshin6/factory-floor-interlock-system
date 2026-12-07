---
name: rest-controller
description: Implements Express REST APIs, payload validation, controller ACK simulation and audit history.
---

# Rest Controller

Implement thin Express routes and centralized validation/errors. All state-changing requests use the same serialized junction service; no raw signal setter. Required routes and suggested read routes are in docs/REQUIREMENTS.md. Add GET /api/junctions and GET /api/junctions/:id for dashboard, optionally GET /api/health. Define exact JSON schema and error/status codes in docs/API.md before frontend integration. Validate junction existence, directions, enums, timestamps, integer sequences, unknown command IDs, filter bounds and payload sizes. Duplicate accepted event must not mutate state; reject conflicting reuse/stale input with documented response. Controller adapter simulates normal auto-ACK and explicit manual ACK/NACK/OFFLINE/delay; allow switching to manual controller response before injecting faults, disable auto-ACK in that mode. ACK correlation includes junction/command ID and observed signal state; never treat send as ACK. Timer callbacks enqueue events, never block HTTP with sleep. Audit events append-only; support history filters event type/direction/mode and bounded pagination. Use local CORS only if needed. Test via actual requests and documented examples.
