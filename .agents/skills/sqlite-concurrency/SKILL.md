---
name: sqlite-concurrency
description: Implements SQLite persistence, transaction consistency, serialized junction queues, and crash recovery.
---

# Sqlite Concurrency

Use Node 24 node:sqlite with a real local database file in server/data (not :memory: except isolated tests). Explain SQL with examples in Bangla: tables, primary key, insert/select, prepared statements and transaction. Build schema/init that is repeatable and does not erase existing data. Persist junction snapshots, vehicle/sequence state, pending command metadata, event identity (unique key) and append-only audit rows. Store all related changes in one short transaction; rollback on errors. Avoid interpolated SQL; parameterize all values. A serialized per-junction queue must include telemetry, manual commands, ticks, ACK/NACK, timeouts and lease expiry; catch errors so one rejected event cannot poison the queue. Keep SQL transaction synchronous, no awaits inside; dispatch simulated controller effects after commit and correlate by command ID. Ensure independent junctions cannot mutate one another. On restart keep queues/mode/history, invalidate stale timers/commands, mark actual unknown and enter recovery/DEGRADED until verified red and clearance; document this conservative choice. Use test DB in a temp directory, never delete real user data. Single-process design only; document multi-instance limitation. Verify duplicate race and restart with tests.
