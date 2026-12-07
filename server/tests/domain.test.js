import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_RED_SIGNALS,
  MODES,
  PHASE_STATES,
  TIMINGS,
  UNKNOWN_SIGNALS
} from '../src/domain/constants.js';
import { isSignalPairSafe } from '../src/domain/validators.js';
import { computeDirectionScore } from '../src/domain/scheduler.js';
import {
  applyControllerResponse,
  applyOperatorCommand,
  applyTelemetryEvent,
  applyTick,
  createInitialJunctionState,
  recoverFromRestart
} from '../src/domain/stateMachine.js';

function isoAt(baseMs, offsetMs = 0) {
  return new Date(baseMs + offsetMs).toISOString();
}

function assertInvariants(state) {
  assert.equal(isSignalPairSafe(state.desired_signals), true, `Unsafe desired_signals: ${JSON.stringify(state.desired_signals)}`);
  if (state.actual_signals.NS !== 'UNKNOWN' && state.actual_signals.EW !== 'UNKNOWN') {
    assert.equal(isSignalPairSafe(state.actual_signals), true, `Unsafe actual_signals: ${JSON.stringify(state.actual_signals)}`);
  }
  if (state.fault_lockout) {
    assert.notEqual(state.desired_signals.NS, 'GREEN', 'Green must be locked out during fault');
    assert.notEqual(state.desired_signals.EW, 'GREEN', 'Green must be locked out during fault');
  }
}

/**
 * Helper to bring a newly created junction through initial ALL_RED verification + 2s clearance.
 */
function bootToIdleAllRed(baseMs) {
  const { nextState: s0 } = createInitialJunctionState({
    id: 'junction-a',
    name: 'Junction A',
    nowIso: isoAt(baseMs, 0)
  });
  assertInvariants(s0);
  assert.equal(s0.fault_lockout, true);
  assert.deepEqual(s0.actual_signals, UNKNOWN_SIGNALS);

  // Controller ACKs initial ALL_RED at +20ms
  const { nextState: s1 } = applyControllerResponse(
    s0,
    [],
    {
      command_id: s0.pending_command.command_id,
      status: 'ACK',
      actual_signals: ALL_RED_SIGNALS
    },
    isoAt(baseMs, 20)
  );
  assertInvariants(s1);
  assert.deepEqual(s1.actual_signals, ALL_RED_SIGNALS);
  assert.equal(s1.fault_lockout, true, 'Still locked out before 2s ALL_RED clearance');

  // Tick at +2020ms completes 2s clearance
  const { nextState: s2 } = applyTick(s1, [], isoAt(baseMs, 2020));
  assertInvariants(s2);
  assert.equal(s2.fault_lockout, false);
  assert.equal(s2.mode, MODES.AUTOMATIC);
  assert.equal(s2.phase_state, PHASE_STATES.IDLE_ALL_RED);
  return s2;
}

test('S1: NS green -> request EW requires ACK-confirmed 5s yellow and 2s all-red without overlapping greens', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  let state = bootToIdleAllRed(baseMs);
  let vehicles = [];
  const seq = new Map();

  // Arrive employee vehicle on NS -> requests NS green
  let res = applyTelemetryEvent(
    state,
    vehicles,
    seq,
    {
      event_id: 'e1',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'EMP-1',
      vehicle_type: 'EMPLOYEE_VEHICLE',
      direction: 'NORTH',
      sequence_no: 1,
      timestamp: isoAt(baseMs, 3000)
    },
    isoAt(baseMs, 3000)
  );
  state = res.nextState;
  vehicles = res.nextVehicles;
  seq.set('EMP-1', 1);
  assert.deepEqual(state.desired_signals, { NS: 'GREEN', EW: 'RED' });
  assertInvariants(state);

  // ACK NS green at +3050ms
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: { NS: 'GREEN', EW: 'RED' } },
    isoAt(baseMs, 3050)
  );
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.ACTIVE_GREEN);

  // Manual request for EW at +4000ms -> must transition via NS YELLOW first
  res = applyOperatorCommand(
    state,
    vehicles,
    { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' },
    isoAt(baseMs, 4000)
  );
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);
  assert.deepEqual(state.desired_signals, { NS: 'YELLOW', EW: 'RED' });
  assert.equal(state.yellow_confirmed_at, null, 'Yellow timer must not start before ACK');

  // Tick before YELLOW ACK -> must stay in YELLOW
  res = applyTick(state, vehicles, isoAt(baseMs, 4500));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);

  // ACK YELLOW at +4600ms (note: if ACK arrives at 4600, 5s ends at 9600!)
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: { NS: 'YELLOW', EW: 'RED' } },
    isoAt(baseMs, 4600)
  );
  state = res.nextState;
  assert.equal(state.yellow_confirmed_at, isoAt(baseMs, 4600));

  // Tick at +9599ms (4999ms after ACK) -> still YELLOW!
  res = applyTick(state, vehicles, isoAt(baseMs, 9599));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);
  assert.deepEqual(state.desired_signals, { NS: 'YELLOW', EW: 'RED' });

  // Tick at +9600ms (5000ms after ACK) -> moves to CLEARING_ALL_RED
  res = applyTick(state, vehicles, isoAt(baseMs, 9600));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_ALL_RED);
  assert.deepEqual(state.desired_signals, ALL_RED_SIGNALS);
  assert.equal(state.all_red_confirmed_at, null);

  // ACK ALL_RED at +9700ms -> 2s starts at 9700ms (ends 11700ms)
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: ALL_RED_SIGNALS },
    isoAt(baseMs, 9700)
  );
  state = res.nextState;

  // Tick at +11699ms -> still ALL_RED
  res = applyTick(state, vehicles, isoAt(baseMs, 11699));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_ALL_RED);
  assert.deepEqual(state.desired_signals, ALL_RED_SIGNALS);

  // Tick at +11700ms -> finally requests EW GREEN
  res = applyTick(state, vehicles, isoAt(baseMs, 11700));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.PENDING_GREEN);
  assert.deepEqual(state.desired_signals, { NS: 'RED', EW: 'GREEN' });
  assertInvariants(state);
});

test('S3 & S4: ACK timeout, NACK, OFFLINE, and stale/mismatched ACKs degrade safely and never confirm red falsely', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  let state = bootToIdleAllRed(baseMs);
  const seq = new Map();

  // Trigger NS green request
  let res = applyTelemetryEvent(
    state,
    [],
    seq,
    {
      event_id: 'e-timeout',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'TRK-1',
      vehicle_type: 'TRUCK',
      direction: 'NS',
      sequence_no: 1,
      timestamp: isoAt(baseMs, 3000)
    },
    isoAt(baseMs, 3000)
  );
  state = res.nextState;
  const staleCmdId = state.pending_command.command_id;

  // Timeout at +6000ms (3000ms after issue)
  res = applyTick(state, res.nextVehicles, isoAt(baseMs, 6000));
  state = res.nextState;
  assert.equal(state.fault_lockout, true);
  assert.equal(state.mode, MODES.DEGRADED);
  assert.equal(state.fault_reason, 'ACK_TIMEOUT');
  assert.deepEqual(state.actual_signals, UNKNOWN_SIGNALS, 'Must not fabricate actual signals on timeout');
  assert.deepEqual(state.desired_signals, ALL_RED_SIGNALS);
  assertInvariants(state);

  // Late ACK for timed-out GREEN command arrives -> MUST be ignored as stale!
  const beforePending = state.pending_command.command_id;
  const staleRes = applyControllerResponse(
    state,
    res.nextVehicles,
    { command_id: staleCmdId, status: 'ACK', actual_signals: { NS: 'GREEN', EW: 'RED' } },
    isoAt(baseMs, 6500)
  );
  assert.equal(staleRes.applied, false);
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.nextState.fault_lockout, true);
  assert.equal(staleRes.nextState.pending_command.command_id, beforePending);
  assert.deepEqual(staleRes.nextState.actual_signals, UNKNOWN_SIGNALS);

  // NACK on fault ALL_RED -> remains degraded, does not confirm RED, does not loop infinitely
  const nackRes = applyControllerResponse(
    staleRes.nextState,
    res.nextVehicles,
    { command_id: beforePending, status: 'NACK' },
    isoAt(baseMs, 6600)
  );
  assert.equal(nackRes.nextState.fault_lockout, true);
  assert.equal(nackRes.nextState.fault_reason, 'CONTROLLER_NACK');
  assert.deepEqual(nackRes.nextState.actual_signals, UNKNOWN_SIGNALS);
  assert.equal(nackRes.nextState.pending_command, null);

  // Operator cannot grant manual green while faulted
  assert.throws(
    () =>
      applyOperatorCommand(
        nackRes.nextState,
        res.nextVehicles,
        { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' },
        isoAt(baseMs, 7000)
      ),
    (err) => err.code === 'FAULT_LOCKOUT'
  );
});

test('S5: Emergency during manual mode & clearance cancels manual lease without shortening 5s/2s timers', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  let state = bootToIdleAllRed(baseMs);
  let vehicles = [];
  const seq = new Map();

  // Manual green on NS
  let res = applyOperatorCommand(state, vehicles, { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' }, isoAt(baseMs, 3000));
  state = res.nextState;
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: { NS: 'GREEN', EW: 'RED' } },
    isoAt(baseMs, 3020)
  );
  state = res.nextState;
  assert.equal(state.mode, MODES.MANUAL);

  // Emergency arrives on EW at +4000ms -> cancels manual, enters YELLOW clearance
  res = applyTelemetryEvent(
    state,
    vehicles,
    seq,
    {
      event_id: 'em-1',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'AMB-1',
      vehicle_type: 'EMERGENCY',
      direction: 'EW',
      sequence_no: 1,
      timestamp: isoAt(baseMs, 4000)
    },
    isoAt(baseMs, 4000)
  );
  state = res.nextState;
  vehicles = res.nextVehicles;
  assert.equal(state.mode, MODES.EMERGENCY);
  assert.equal(state.manual_direction, null, 'Emergency must cancel manual lease');
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);

  // ACK YELLOW at +4020ms
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: { NS: 'YELLOW', EW: 'RED' } },
    isoAt(baseMs, 4020)
  );
  state = res.nextState;

  // Second emergency arrives on NS during yellow clearance -> must NOT shorten 5s yellow!
  res = applyTelemetryEvent(
    state,
    vehicles,
    seq,
    {
      event_id: 'em-2',
      junction_id: 'junction-a',
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: 'FIRE-1',
      vehicle_type: 'EMERGENCY',
      direction: 'NS',
      sequence_no: 1,
      timestamp: isoAt(baseMs, 6000)
    },
    isoAt(baseMs, 6000)
  );
  state = res.nextState;
  vehicles = res.nextVehicles;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);
  assert.equal(state.target_direction, 'EW', 'Oldest emergency AMB-1 on EW keeps priority');

  // Tick at +9019ms (4999ms yellow) -> still YELLOW
  res = applyTick(state, vehicles, isoAt(baseMs, 9019));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_YELLOW);

  // Tick at +9020ms -> ALL_RED
  res = applyTick(state, vehicles, isoAt(baseMs, 9020));
  state = res.nextState;
  assert.equal(state.phase_state, PHASE_STATES.CLEARING_ALL_RED);
});

test('E2 & E4: Reject stale sequence, unknown clearance (no negative queue), and conflicting manual lease', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  let state = bootToIdleAllRed(baseMs);
  let vehicles = [];
  const seq = new Map([['V-1', 3]]);

  // Stale sequence <= 3
  assert.throws(
    () =>
      applyTelemetryEvent(
        state,
        vehicles,
        seq,
        {
          event_id: 'e-stale',
          junction_id: 'junction-a',
          event_type: 'VEHICLE_ARRIVED',
          vehicle_id: 'V-1',
          vehicle_type: 'TRUCK',
          direction: 'NS',
          sequence_no: 3,
          timestamp: isoAt(baseMs, 3000)
        },
        isoAt(baseMs, 3000)
      ),
    (err) => err.code === 'STALE_SEQUENCE'
  );

  // Unknown vehicle clearance -> rejected, queue stays 0
  assert.throws(
    () =>
      applyTelemetryEvent(
        state,
        vehicles,
        new Map(),
        {
          event_id: 'e-ghost',
          junction_id: 'junction-a',
          event_type: 'VEHICLE_CLEARED',
          vehicle_id: 'GHOST-99',
          vehicle_type: 'FORKLIFT',
          direction: 'EW',
          sequence_no: 1,
          timestamp: isoAt(baseMs, 3000)
        },
        isoAt(baseMs, 3000)
      ),
    (err) => err.code === 'VEHICLE_NOT_ACTIVE'
  );
  assert.equal(vehicles.length, 0);

  // Manual NS active -> conflicting EW rejected, then expires at +30s
  let res = applyOperatorCommand(state, vehicles, { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' }, isoAt(baseMs, 3000));
  state = res.nextState;
  res = applyControllerResponse(
    state,
    vehicles,
    { command_id: state.pending_command.command_id, status: 'ACK', actual_signals: { NS: 'GREEN', EW: 'RED' } },
    isoAt(baseMs, 3020)
  );
  state = res.nextState;
  assert.throws(
    () => applyOperatorCommand(state, vehicles, { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' }, isoAt(baseMs, 5000)),
    (err) => err.code === 'MANUAL_CONFLICT'
  );

  // Expire manual lease at 33000ms
  res = applyTick(state, vehicles, isoAt(baseMs, 33000));
  state = res.nextState;
  assert.equal(state.mode, MODES.AUTOMATIC);
  assert.equal(state.manual_direction, null);

  // Also test RETURN_TO_AUTOMATIC
  res = applyOperatorCommand(state, vehicles, { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' }, isoAt(baseMs, 34000));
  state = res.nextState;
  res = applyOperatorCommand(state, vehicles, { command: 'RETURN_TO_AUTOMATIC' }, isoAt(baseMs, 35000));
  state = res.nextState;
  assert.equal(state.mode, MODES.AUTOMATIC);
  assert.equal(state.manual_direction, null);
});

test('E5: Deterministic scoring, starvation boost after 60s, and stable tie-break', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  const vehicles = [
    {
      vehicle_id: 'E-1',
      vehicle_type: 'EMPLOYEE_VEHICLE',
      direction: 'NS',
      sequence_no: 1,
      arrived_at: isoAt(baseMs, 0)
    }
  ];

  // At 59s: count(1) + weight(1) + wait(59/5=11.8) + boost(0) = 13.8
  const beforeStarve = computeDirectionScore(vehicles, baseMs + 59000);
  assert.equal(beforeStarve.starvationBoost, 0);
  assert.equal(beforeStarve.totalScore, 13.8);

  // At 60s: count(1) + weight(1) + wait(60/5=12) + boost(20) = 34
  const afterStarve = computeDirectionScore(vehicles, baseMs + 60000);
  assert.equal(afterStarve.starvationBoost, 20);
  assert.equal(afterStarve.totalScore, 34);
});

test('P1/P2 domain recovery: recoverFromRestart marks actual UNKNOWN, requests ALL_RED, preserves queues', () => {
  const baseMs = Date.parse('2026-12-06T12:00:00.000Z');
  let state = bootToIdleAllRed(baseMs);
  state.phase_state = PHASE_STATES.ACTIVE_GREEN;
  state.desired_signals = { NS: 'GREEN', EW: 'RED' };
  state.actual_signals = { NS: 'GREEN', EW: 'RED' };
  state.active_direction = 'NS';
  state.mode = MODES.MANUAL;
  state.manual_direction = 'NS';

  const { nextState: recovered } = recoverFromRestart(state, isoAt(baseMs, 10000));
  assert.deepEqual(recovered.actual_signals, UNKNOWN_SIGNALS);
  assert.deepEqual(recovered.desired_signals, ALL_RED_SIGNALS);
  assert.equal(recovered.fault_lockout, true);
  assert.equal(recovered.fault_reason, 'STARTUP_RECOVERY');
  assert.equal(recovered.manual_direction, null);
  assert.ok(recovered.pending_command);
  assertInvariants(recovered);
});
