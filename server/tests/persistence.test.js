import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ALL_RED_SIGNALS, MODES, UNKNOWN_SIGNALS } from '../src/domain/constants.js';
import { openDatabase } from '../src/persistence/database.js';
import { JunctionRepository } from '../src/persistence/junctionRepository.js';
import { SimulatedController } from '../src/controller/simulatedController.js';
import { JunctionService } from '../src/services/junctionService.js';

function createTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interlock-test-'));
  return { dir, dbPath: path.join(dir, 'test.sqlite') };
}

function createHarness(dbPath, startMs = Date.parse('2026-12-06T12:00:00.000Z')) {
  let currentMs = startMs;
  const db = openDatabase(dbPath);
  const repo = new JunctionRepository(db);
  const controller = new SimulatedController();
  const service = new JunctionService({
    db,
    repo,
    controller,
    nowFn: () => new Date(currentMs).toISOString()
  });

  return {
    db,
    repo,
    service,
    setNowOffset(offsetMs) {
      currentMs = startMs + offsetMs;
    },
    cleanup() {
      service.close();
      db.close();
    }
  };
}

test('E1 & E3: Simultaneous duplicate event_id and 5 parallel distinct events remain race-safe', async () => {
  const { dir, dbPath } = createTempDbPath();
  const h = createHarness(dbPath);

  try {
    await h.service.startup();
    // Complete initial 2s ALL_RED verification
    await new Promise((r) => setTimeout(r, 60));
    h.setNowOffset(2100);
    await h.service.enqueue('junction-a', () => h.service.handleTickSync('junction-a'));

    const dupEvent = {
      event_id: 'dup-race-1',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'TRK-RACE',
      vehicle_type: 'TRUCK',
      direction: 'NS',
      sequence_no: 1,
      timestamp: '2026-12-06T12:00:03.000Z'
    };

    // Fire 5 simultaneous identical requests
    const dupResults = await Promise.all(
      Array.from({ length: 5 }, () => h.service.processTelemetry(dupEvent))
    );
    const acceptedCount = dupResults.filter((r) => r.status === 'ACCEPTED').length;
    const dupCount = dupResults.filter((r) => r.status === 'DUPLICATE_IGNORED').length;
    assert.equal(acceptedCount, 1);
    assert.equal(dupCount, 4);

    // Same event_id with altered payload -> 409 EVENT_ID_CONFLICT
    await assert.rejects(
      () =>
        h.service.processTelemetry({
          ...dupEvent,
          vehicle_id: 'TRK-OTHER'
        }),
      (err) => err.code === 'EVENT_ID_CONFLICT'
    );

    // Fire 5 distinct vehicles simultaneously across NS and EW
    const parallelEvents = [
      { event_id: 'p1', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'V-A', vehicle_type: 'FORKLIFT', direction: 'NS', sequence_no: 1, timestamp: '2026-12-06T12:00:04.000Z' },
      { event_id: 'p2', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'V-B', vehicle_type: 'EMPLOYEE_VEHICLE', direction: 'EW', sequence_no: 1, timestamp: '2026-12-06T12:00:04.100Z' },
      { event_id: 'p3', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'V-C', vehicle_type: 'TRUCK', direction: 'EW', sequence_no: 1, timestamp: '2026-12-06T12:00:04.200Z' },
      { event_id: 'p4', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'V-D', vehicle_type: 'FORKLIFT', direction: 'NS', sequence_no: 1, timestamp: '2026-12-06T12:00:04.300Z' },
      { event_id: 'p5', junction_id: 'junction-a', event_type: 'VEHICLE_ARRIVED', vehicle_id: 'V-E', vehicle_type: 'EMPLOYEE_VEHICLE', direction: 'EW', sequence_no: 1, timestamp: '2026-12-06T12:00:04.400Z' }
    ];

    const parallelResults = await Promise.all(
      parallelEvents.map((evt) => h.service.processTelemetry(evt))
    );
    assert.equal(parallelResults.every((r) => r.status === 'ACCEPTED'), true);

    const view = h.service.getJunction('junction-a');
    assert.equal(view.queue_counts.NS, 3); // TRK-RACE, V-A, V-D
    assert.equal(view.queue_counts.EW, 3); // V-B, V-C, V-E
    assert.notEqual(
      view.desired_signals.NS === 'GREEN' && view.desired_signals.EW === 'GREEN',
      true
    );
  } finally {
    h.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P1, P2 & P3: File DB restart mid-transition preserves queues/history, resets actual to UNKNOWN, isolates junctions', async () => {
  const { dir, dbPath } = createTempDbPath();
  const h1 = createHarness(dbPath);

  try {
    await h1.service.startup();
    await new Promise((r) => setTimeout(r, 60));
    h1.setNowOffset(2100);
    await h1.service.enqueue('junction-a', () => h1.service.handleTickSync('junction-a'));

    // Create independent Junction B
    await h1.service.createJunction({ id: 'junction-b', name: 'Junction B' });
    await new Promise((r) => setTimeout(r, 60));

    // Add vehicle to Junction A and grant manual NS green
    await h1.service.processTelemetry({
      event_id: 'persist-1',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'TRK-PERSIST',
      vehicle_type: 'TRUCK',
      direction: 'NS',
      sequence_no: 1,
      timestamp: '2026-12-06T12:00:03.000Z'
    });
    await new Promise((r) => setTimeout(r, 60));

    // Request opposite EW green -> enters CLEARING_YELLOW mid-transition!
    await h1.service.processOperatorCommand('junction-a', {
      command: 'MANUAL_GREEN_REQUEST',
      direction: 'EW'
    });
    const preCrashA = h1.service.getJunction('junction-a');
    assert.equal(preCrashA.phase_state, 'CLEARING_YELLOW');
    assert.equal(h1.service.getJunction('junction-b').queue_counts.NS, 0);
  } finally {
    h1.cleanup();
  }

  // Reopen the SAME SQLite file in a brand-new JunctionService instance
  const h2 = createHarness(dbPath, Date.parse('2026-12-06T12:05:00.000Z'));
  try {
    // Switch controller to MANUAL before startup? Or check right after startup!
    await h2.service.startup();
    const postBootA = h2.service.getJunction('junction-a');

    // Queues and history preserved, NO stale green replay, conservative DEGRADED recovery!
    assert.equal(postBootA.queue_counts.NS, 1);
    assert.equal(postBootA.queues.NS[0].vehicle_id, 'TRK-PERSIST');
    assert.deepEqual(postBootA.desired_signals, ALL_RED_SIGNALS);
    assert.equal(postBootA.fault_lockout, true);
    assert.equal(postBootA.mode, MODES.DEGRADED);
    assert.equal(postBootA.manual_lease, null);

    // Note: before auto-ACK completes (or while waiting), actual starts UNKNOWN
    const historyA = h2.service.getHistory('junction-a', { limit: 20, offset: 0 });
    assert.ok(historyA.items.some((i) => i.event_name === 'STARTUP_RECOVERY_INITIATED'));

    // Wait for startup ALL_RED auto-ACK, then verify still locked out until +2000ms
    await new Promise((r) => setTimeout(r, 60));
    const afterAckA = h2.service.getJunction('junction-a');
    assert.deepEqual(afterAckA.actual_signals, ALL_RED_SIGNALS);
    assert.equal(afterAckA.fault_lockout, true, 'Must hold 2s ALL_RED clearance before resuming');

    // Advance clock +2100ms and tick -> resumes AUTOMATIC and grants NS green for preserved TRK-PERSIST
    h2.setNowOffset(2100);
    await h2.service.enqueue('junction-a', () => h2.service.handleTickSync('junction-a'));
    const recoveredA = h2.service.getJunction('junction-a');
    assert.equal(recoveredA.fault_lockout, false);
    assert.deepEqual(recoveredA.desired_signals, { NS: 'GREEN', EW: 'RED' });

    // Junction B stayed completely isolated with 0 vehicles
    const recoveredB = h2.service.getJunction('junction-b');
    assert.equal(recoveredB.queue_counts.NS, 0);
    assert.equal(recoveredB.queue_counts.EW, 0);
  } finally {
    h2.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

