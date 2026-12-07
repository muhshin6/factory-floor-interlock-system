import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../src/persistence/database.js';
import { JunctionRepository } from '../src/persistence/junctionRepository.js';
import { SimulatedController } from '../src/controller/simulatedController.js';
import { JunctionService } from '../src/services/junctionService.js';
import { createApp } from '../src/app.js';

async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interlock-api-'));
  const dbPath = path.join(dir, 'api-test.sqlite');
  const db = openDatabase(dbPath);
  const repo = new JunctionRepository(db);
  const controller = new SimulatedController();
  const service = new JunctionService({ db, repo, controller });
  await service.startup();

  const app = createApp(service);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api`;

  return {
    baseUrl,
    service,
    async close() {
      service.close();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function api(baseUrl, pathname, options = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

test('REST API: S2 raw signal rejection, S1 real-time 5s+2s transition, E1/E2/E3, S4 manual ACK/NACK/recovery, P3 & A1', async () => {
  const ctx = await startTestServer();
  const { baseUrl } = ctx;

  try {
    // Root route returns 200 (built client or API directory) and unknown /api/* returns 404
    const rootRes = await fetch(baseUrl.replace(/\/api$/, '/'));
    assert.equal(rootRes.status, 200);
    const missingApi = await api(baseUrl, '/unknown-route');
    assert.equal(missingApi.status, 404);
    assert.equal(missingApi.data.error, 'NOT_FOUND');

    // Health check
    const health = await api(baseUrl, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // Wait for initial 2s startup ALL_RED verification (real wall clock)
    await new Promise((r) => setTimeout(r, 2200));
    const initJ = await api(baseUrl, '/junctions/junction-a');
    assert.equal(initJ.status, 200);
    assert.equal(initJ.data.junction.fault_lockout, false);
    assert.deepEqual(initJ.data.junction.actual_signals, { NS: 'RED', EW: 'RED' });

    // S2: Reject direct raw signal write on commands & telemetry
    const rawCmd = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { desired_signals: { NS: 'GREEN', EW: 'GREEN' } }
    });
    assert.equal(rawCmd.status, 400);
    assert.equal(rawCmd.data.error, 'RAW_SIGNAL_WRITE_FORBIDDEN');

    const rawTel = await api(baseUrl, '/telemetry/events', {
      method: 'POST',
      body: {
        event_id: 'bad-raw',
        junction_id: 'junction-a',
        event_type: 'VEHICLE_ARRIVED',
        vehicle_id: 'X1',
        vehicle_type: 'TRUCK',
        direction: 'NS',
        sequence_no: 1,
        timestamp: new Date().toISOString(),
        signals: { NS: 'GREEN', EW: 'RED' }
      }
    });
    assert.equal(rawTel.status, 400);
    assert.equal(rawTel.data.error, 'RAW_SIGNAL_WRITE_FORBIDDEN');

    // P3: Create Junction B dynamically
    const createB = await api(baseUrl, '/junctions', {
      method: 'POST',
      body: { id: 'junction-b', name: 'Junction B - Dock' }
    });
    assert.equal(createB.status, 201);

    // E3: Fire 4 parallel distinct arrivals to Junction A + 1 duplicate race
    const nowIso = new Date().toISOString();
    const batch = [
      { event_id: 'api-1', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'T-1', vehicle_type: 'TRUCK', direction: 'NORTH', sequence_no: 1, timestamp: nowIso },
      { event_id: 'api-2', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'F-1', vehicle_type: 'FORKLIFT', direction: 'SOUTH', sequence_no: 1, timestamp: nowIso },
      { event_id: 'api-3', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'E-1', vehicle_type: 'EMPLOYEE_VEHICLE', direction: 'EAST', sequence_no: 1, timestamp: nowIso },
      { event_id: 'api-1', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'T-1', vehicle_type: 'TRUCK', direction: 'NORTH', sequence_no: 1, timestamp: nowIso }
    ];
    const batchRes = await Promise.all(
      batch.map((b) => api(baseUrl, '/telemetry/events', { method: 'POST', body: b }))
    );
    assert.equal(batchRes.every((r) => r.status === 200), true);
    assert.equal(batchRes.filter((r) => r.data.duplicate).length, 1);

    // Wait briefly for AUTO_ACK on NS GREEN
    await new Promise((r) => setTimeout(r, 120));
    const afterNs = await api(baseUrl, '/junctions/junction-a');
    assert.deepEqual(afterNs.data.junction.actual_signals, { NS: 'GREEN', EW: 'RED' });

    // Junction B stayed isolated (0 vehicles)
    const jB = await api(baseUrl, '/junctions/junction-b');
    assert.equal(jB.data.junction.queue_counts.NS, 0);
    assert.equal(jB.data.junction.queue_counts.EW, 0);

    // E2: Unknown vehicle clearance rejected cleanly (409), queue unchanged
    const ghostClear = await api(baseUrl, '/telemetry/events', {
      method: 'POST',
      body: {
        event_id: 'api-ghost',
        junction_id: 'junction-a',
        event_type: 'VEHICLE_CLEARED',
        vehicle_id: 'UNKNOWN-9',
        vehicle_type: 'TRUCK',
        direction: 'EW',
        sequence_no: 1,
        timestamp: new Date().toISOString()
      }
    });
    assert.equal(ghostClear.status, 409);
    assert.equal(ghostClear.data.error, 'VEHICLE_NOT_ACTIVE');

    // S1 real-time stopwatch trace: manual EW green from NS green -> >=5s YELLOW + >=2s ALL_RED
    const tStart = Date.now();
    const manEw = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' }
    });
    assert.equal(manEw.status, 200);
    assert.deepEqual(manEw.data.junction.desired_signals, { NS: 'YELLOW', EW: 'RED' });

    // At +2.5s must STILL be YELLOW or clearing (never GREEN on EW yet)
    await new Promise((r) => setTimeout(r, 2500));
    const midYellow = await api(baseUrl, '/junctions/junction-a');
    assert.equal(midYellow.data.junction.actual_signals.EW, 'RED');

    // At +5.5s (after 5s yellow) must be ALL_RED, NOT EW GREEN yet
    await new Promise((r) => setTimeout(r, 3000));
    const midRed = await api(baseUrl, '/junctions/junction-a');
    assert.equal(midRed.data.junction.actual_signals.NS, 'RED');
    assert.equal(midRed.data.junction.actual_signals.EW, 'RED');

    // At +7.6s (after 5s yellow + 2s all-red + ACKs) EW should be GREEN
    await new Promise((r) => setTimeout(r, 2100));
    const afterEw = await api(baseUrl, '/junctions/junction-a');
    const elapsed = Date.now() - tStart;
    assert.ok(elapsed >= 7000, `Expected real clearance >= 7000ms, got ${elapsed}ms`);
    assert.deepEqual(afterEw.data.junction.actual_signals, { NS: 'RED', EW: 'GREEN' });

    // S4: Switch controller to MANUAL, request RETURN_TO_AUTOMATIC + NS arrival to get pending command, inject NACK & stale ACK
    await api(baseUrl, '/controller/mode', {
      method: 'POST',
      body: { junction_id: 'junction-a', response_mode: 'MANUAL' }
    });

    // Stale ACK rejected with 409 and audited
    const staleAck = await api(baseUrl, '/controller/ack', {
      method: 'POST',
      body: {
        junction_id: 'junction-a',
        command_id: 'cmd-stale-999',
        status: 'ACK',
        actual_signals: { NS: 'RED', EW: 'RED' }
      }
    });
    assert.equal(staleAck.status, 409);
    assert.equal(staleAck.data.error, 'STALE_OR_UNKNOWN_COMMAND_ID');

    // Trigger emergency on NS so a YELLOW command becomes pending in MANUAL controller mode
    const emRes = await api(baseUrl, '/telemetry/events', {
      method: 'POST',
      body: {
        event_id: 'api-em-1',
        junction_id: 'junction-a',
        event_type: 'VEHICLE_ARRIVED',
        vehicle_id: 'AMB-9',
        vehicle_type: 'EMERGENCY',
        direction: 'NS',
        sequence_no: 1,
        timestamp: new Date().toISOString()
      }
    });
    assert.equal(emRes.status, 200);
    const pendingCmdId = emRes.data.junction.pending_command.command_id;

    // Inject NACK -> enters DEGRADED, requests ALL_RED without falsely confirming RED
    const nackRes = await api(baseUrl, '/controller/ack', {
      method: 'POST',
      body: {
        junction_id: 'junction-a',
        command_id: pendingCmdId,
        status: 'NACK'
      }
    });
    assert.equal(nackRes.status, 200);
    assert.equal(nackRes.data.junction.fault_lockout, true);
    assert.equal(nackRes.data.junction.mode, 'DEGRADED');
    assert.deepEqual(nackRes.data.junction.desired_signals, { NS: 'RED', EW: 'RED' });

    // A1: Filterable history checks
    const faultHist = await api(baseUrl, '/junctions/junction-a/history?event_type=FAULT&limit=10');
    assert.equal(faultHist.status, 200);
    assert.ok(faultHist.data.items.length >= 1);
    assert.equal(faultHist.data.items[0].event_category, 'FAULT');

    const telHist = await api(baseUrl, '/junctions/junction-a/history?event_type=TELEMETRY&direction=NS&limit=10');
    assert.equal(telHist.status, 200);
    assert.ok(telHist.data.items.every((i) => i.direction === 'NS'));
  } finally {
    await ctx.close();
  }
});



test('REST API: E4 409 manual conflict, S3/S4 delayed late ACK + OFFLINE + CLEAR_FAULT recovery', async () => {
  const ctx = await startTestServer();
  const { baseUrl } = ctx;

  try {
    // Wait for initial 2s startup ALL_RED verification
    await new Promise((r) => setTimeout(r, 2200));

    // E4: Manual NS active -> conflicting EW rejected with 409 MANUAL_CONFLICT
    const manNs = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' }
    });
    assert.equal(manNs.status, 200);
    await new Promise((r) => setTimeout(r, 100));

    const manConflict = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' }
    });
    assert.equal(manConflict.status, 409);
    assert.equal(manConflict.data.error, 'MANUAL_CONFLICT');

    // Return to auto, switch controller to MANUAL, request EW manual green -> test delayed ACK > 3s timeout
    await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'RETURN_TO_AUTOMATIC' }
    });
    await api(baseUrl, '/controller/mode', {
      method: 'POST',
      body: { junction_id: 'junction-a', response_mode: 'MANUAL' }
    });

    const reqEw = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' }
    });
    assert.equal(reqEw.status, 200);
    const pendingId = reqEw.data.junction.pending_command.command_id;

    // Schedule delayed ACK at 3400ms (ACK_TIMEOUT_MS is 3000ms)
    const delayed = await api(baseUrl, '/controller/ack', {
      method: 'POST',
      body: {
        junction_id: 'junction-a',
        command_id: pendingId,
        status: 'ACK',
        actual_signals: { NS: 'YELLOW', EW: 'RED' },
        delay_ms: 3400
      }
    });
    assert.equal(delayed.status, 202);
    assert.equal(delayed.data.scheduled, true);

    // Wait 3600ms -> timeout fires at 3000ms (DEGRADED), then late ACK at 3400ms is ignored as stale
    await new Promise((r) => setTimeout(r, 3600));
    const afterLate = await api(baseUrl, '/junctions/junction-a');
    assert.equal(afterLate.data.junction.fault_lockout, true);
    assert.equal(afterLate.data.junction.fault_reason, 'ACK_TIMEOUT');
    assert.deepEqual(afterLate.data.junction.actual_signals, { NS: 'UNKNOWN', EW: 'UNKNOWN' });

    const staleHist = await api(baseUrl, '/junctions/junction-a/history?event_type=STALE_ACK_IGNORED');
    assert.equal(staleHist.status, 200);
    assert.ok(staleHist.data.items.length >= 1);

    // Restore AUTO_ACK -> dispatches pending ALL_RED; verify CLEAR_FAULT blocks before 2s clearance, then succeeds after 2s!
    await api(baseUrl, '/controller/mode', {
      method: 'POST',
      body: { junction_id: 'junction-a', response_mode: 'AUTO_ACK', auto_delay_ms: 20 }
    });
    await new Promise((r) => setTimeout(r, 80));

    const verifyEarly = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'CLEAR_FAULT' }
    });
    assert.equal(verifyEarly.status, 409);
    assert.ok(
      ['RECOVERY_NOT_READY', 'RECOVERY_VERIFICATION_STARTED'].includes(verifyEarly.data.error),
      `Expected recovery block before 2s clearance, got ${verifyEarly.data.error}`
    );

    // Wait for ALL_RED auto-ACK + 2s clearance
    await new Promise((r) => setTimeout(r, 2200));
    const cleared = await api(baseUrl, '/junctions/junction-a/commands', {
      method: 'POST',
      body: { command: 'CLEAR_FAULT' }
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.junction.fault_lockout, false);
    assert.equal(cleared.data.junction.mode, 'AUTOMATIC');
  } finally {
    await ctx.close();
  }
});
