---
name: operator-dashboard
description: Builds React operator console with live polling, controls, stress testing and error states.
---

# Operator Dashboard

Build a clear React/Vite responsive dashboard, backed by actual APIs; no mocked state presented as real. Use junction selector/create form, two signal diagrams or labeled desired/actual rows, queue counts, active mode, pending command, controller online/offline/unknown and fault banner. Display all-red/yellow/green and unknown using text as well as color. Use ~1s polling with cleanup, abort stale requests on junction change and avoid out-of-order UI responses. Keep last successful values visibly stale if API disconnects; never imply actual red if unknown. Provide vehicle arrival/clearance controls with valid IDs and sequences, emergency, manual request/return, ACK/NACK/OFFLINE/delay controls wired to controller simulation. Stress button sends 4–5 concurrent real API requests using Promise.allSettled and distinct IDs; show results. Include filters and useful loading/disabled/error states; no optimistic mutation of actual signals. Verify in browser at desktop and mobile widths and inspect network errors. Prioritize function before design polish.
