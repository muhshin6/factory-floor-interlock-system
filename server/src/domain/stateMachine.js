import {
  ALL_RED_SIGNALS,
  AUTO_RECOVERABLE_FAULTS,
  CONTROLLER_MODES,
  MODES,
  PHASE_STATES,
  SIGNAL_COLORS,
  TIMINGS,
  UNKNOWN_SIGNALS,
  VEHICLE_TYPES
} from './constants.js';
import { DomainError } from './errors.js';
import { arbitrateTargetDirection, findOldestEmergencyVehicle } from './scheduler.js';
import {
  assertSignalPairSafe,
  buildSignalsForDirection,
  isSignalPairSafe,
  normalizeDirection,
  parseIsoTimestamp,
  signalsEqual,
  validateVehicleType
} from './validators.js';

function addMsIso(baseIso, ms) {
  return new Date(Date.parse(baseIso) + ms).toISOString();
}

function cloneState(state) {
  return {
    ...state,
    desired_signals: { ...state.desired_signals },
    actual_signals: { ...state.actual_signals },
    pending_command: state.pending_command
      ? {
          ...state.pending_command,
          target_signals: { ...state.pending_command.target_signals }
        }
      : null
  };
}

function makeAudit(state, category, eventName, direction, details, nowIso) {
  return {
    junction_id: state.id,
    event_category: category,
    event_name: eventName,
    direction: direction ?? null,
    mode: state.mode,
    revision: state.revision,
    details,
    created_at: nowIso
  };
}

function issueControllerCommand(state, targetSignals, reason, nowIso, auditEvents, effects) {
  assertSignalPairSafe(targetSignals, 'controller command target');
  state.revision += 1;
  const cmd = {
    command_id: `cmd-${state.id}-${state.revision}`,
    target_signals: { ...targetSignals },
    issued_at: nowIso,
    timeout_at: addMsIso(nowIso, TIMINGS.ACK_TIMEOUT_MS),
    revision: state.revision,
    reason
  };
  state.desired_signals = { ...targetSignals };
  state.pending_command = cmd;
  auditEvents.push(
    makeAudit(
      state,
      'CONTROLLER',
      'COMMAND_ISSUED',
      state.active_direction || state.target_direction || 'ALL',
      { command_id: cmd.command_id, target_signals: cmd.target_signals, reason },
      nowIso
    )
  );
  effects.push({
    type: 'DISPATCH_CONTROLLER_COMMAND',
    junction_id: state.id,
    command: cmd
  });
}

function enterFaultLockout(state, faultReason, details, nowIso, auditEvents, effects, requestRed = true) {
  state.fault_lockout = true;
  state.fault_reason = faultReason;
  state.mode = MODES.DEGRADED;
  state.phase_state = PHASE_STATES.FAULT_RECOVERY;
  state.manual_direction = null;
  state.manual_expires_at = null;
  state.yellow_confirmed_at = null;
  state.green_confirmed_at = null;
  state.target_direction = null;
  state.pending_command = null;
  state.desired_signals = { ...ALL_RED_SIGNALS };
  state.revision += 1;

  auditEvents.push(
    makeAudit(
      state,
      'FAULT',
      'ENTERED_DEGRADED',
      'ALL',
      { fault_reason: faultReason, ...details },
      nowIso
    )
  );

  const alreadyConfirmedAllRed = signalsEqual(state.actual_signals, ALL_RED_SIGNALS);
  if (requestRed && !alreadyConfirmedAllRed) {
    issueControllerCommand(
      state,
      ALL_RED_SIGNALS,
      `FAULT_ALL_RED:${faultReason}`,
      nowIso,
      auditEvents,
      effects
    );
  }
}

/**
 * Evaluates arbitration and advances desired phase transitions safely.
 * Guarantees:
 *   - Never issues green while fault_lockout is true
 *   - Never skips 5s YELLOW or 2s ALL_RED clearance
 *   - Never shortens active clearance timers
 *   - Never overwrites an in-flight pending_command
 */
function advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects) {
  const nowMs = Date.parse(nowIso);

  // If a command is already in-flight, wait for ACK or ACK timeout before issuing another
  if (state.pending_command) {
    const decision = arbitrateTargetDirection(state, activeVehicles, nowMs);
    if (!state.fault_lockout) {
      state.mode = decision.effectiveMode;
      // Update desired target direction during clearance so post-clearance picks latest priority
      if (
        state.phase_state === PHASE_STATES.CLEARING_YELLOW ||
        state.phase_state === PHASE_STATES.CLEARING_ALL_RED
      ) {
        state.target_direction = decision.targetDirection;
      }
    }
    return;
  }

  // Handle FAULT_RECOVERY auto-clear (only for startup/initial red verification)
  if (state.fault_lockout) {
    state.mode = MODES.DEGRADED;
    if (
      AUTO_RECOVERABLE_FAULTS.has(state.fault_reason) &&
      signalsEqual(state.actual_signals, ALL_RED_SIGNALS) &&
      state.all_red_confirmed_at &&
      nowMs - Date.parse(state.all_red_confirmed_at) >= TIMINGS.ALL_RED_CLEARANCE_MS &&
      state.controller_response_mode !== CONTROLLER_MODES.OFFLINE
    ) {
      const previousFault = state.fault_reason;
      state.fault_lockout = false;
      state.fault_reason = null;
      state.phase_state = PHASE_STATES.IDLE_ALL_RED;
      state.active_direction = null;
      state.revision += 1;
      auditEvents.push(
        makeAudit(
          state,
          'RECOVERY',
          'STARTUP_CLEARANCE_VERIFIED',
          'ALL',
          { cleared_fault: previousFault },
          nowIso
        )
      );
    } else {
      return;
    }
  }

  // Expire manual lease if elapsed
  if (
    state.mode === MODES.MANUAL &&
    state.manual_expires_at &&
    nowMs >= Date.parse(state.manual_expires_at)
  ) {
    const expiredDir = state.manual_direction;
    state.manual_direction = null;
    state.manual_expires_at = null;
    state.mode = MODES.AUTOMATIC;
    state.revision += 1;
    auditEvents.push(
      makeAudit(
        state,
        'COMMAND',
        'MANUAL_LEASE_EXPIRED',
        expiredDir,
        { expired_at: nowIso },
        nowIso
      )
    );
  }

  const decision = arbitrateTargetDirection(state, activeVehicles, nowMs);
  state.mode = decision.effectiveMode;

  if (state.phase_state === PHASE_STATES.IDLE_ALL_RED) {
    if (!signalsEqual(state.actual_signals, ALL_RED_SIGNALS)) {
      // Safety guard: never grant green unless actual ALL_RED is confirmed
      return;
    }
    const redMs = state.all_red_confirmed_at ? Date.parse(state.all_red_confirmed_at) : 0;
    if (nowMs - redMs < TIMINGS.ALL_RED_CLEARANCE_MS) {
      return;
    }
    if (decision.targetDirection) {
      state.target_direction = decision.targetDirection;
      state.active_direction = decision.targetDirection;
      state.phase_state = PHASE_STATES.PENDING_GREEN;
      const greenSignals = buildSignalsForDirection(decision.targetDirection, SIGNAL_COLORS.GREEN);
      issueControllerCommand(state, greenSignals, decision.reason, nowIso, auditEvents, effects);
    }
    return;
  }

  if (state.phase_state === PHASE_STATES.ACTIVE_GREEN) {
    if (!decision.targetDirection) {
      // Keep active green if already serving or idle hold; manual return with empty queues can stay green
      return;
    }
    if (decision.targetDirection === state.active_direction) {
      return;
    }
    // Phase switch required: MUST enter YELLOW first (never direct green-to-green)
    state.target_direction = decision.targetDirection;
    state.phase_state = PHASE_STATES.CLEARING_YELLOW;
    state.yellow_confirmed_at = null;
    state.green_confirmed_at = null;
    const yellowSignals = buildSignalsForDirection(state.active_direction, SIGNAL_COLORS.YELLOW);
    issueControllerCommand(
      state,
      yellowSignals,
      `CLEARANCE_YELLOW_FOR:${decision.targetDirection}:${decision.reason}`,
      nowIso,
      auditEvents,
      effects
    );
    return;
  }

  if (state.phase_state === PHASE_STATES.CLEARING_YELLOW) {
    state.target_direction = decision.targetDirection;
    if (!state.yellow_confirmed_at) return;
    const yellowElapsed = nowMs - Date.parse(state.yellow_confirmed_at);
    if (yellowElapsed >= TIMINGS.YELLOW_CLEARANCE_MS) {
      state.phase_state = PHASE_STATES.CLEARING_ALL_RED;
      state.all_red_confirmed_at = null;
      issueControllerCommand(
        state,
        ALL_RED_SIGNALS,
        'CLEARANCE_ALL_RED_AFTER_YELLOW',
        nowIso,
        auditEvents,
        effects
      );
    }
    return;
  }

  if (state.phase_state === PHASE_STATES.CLEARING_ALL_RED) {
    state.target_direction = decision.targetDirection;
    if (!state.all_red_confirmed_at) return;
    const redElapsed = nowMs - Date.parse(state.all_red_confirmed_at);
    if (redElapsed >= TIMINGS.ALL_RED_CLEARANCE_MS) {
      if (decision.targetDirection) {
        state.active_direction = decision.targetDirection;
        state.target_direction = decision.targetDirection;
        state.phase_state = PHASE_STATES.PENDING_GREEN;
        const greenSignals = buildSignalsForDirection(decision.targetDirection, SIGNAL_COLORS.GREEN);
        issueControllerCommand(
          state,
          greenSignals,
          `POST_CLEARANCE_GREEN:${decision.reason}`,
          nowIso,
          auditEvents,
          effects
        );
      } else {
        state.phase_state = PHASE_STATES.IDLE_ALL_RED;
        state.active_direction = null;
        state.target_direction = null;
      }
    }
  }
}

/**
 * Creates a brand-new junction snapshot in conservative ALL_RED verification state.
 */
export function createInitialJunctionState({ id, name, nowIso }) {
  const state = {
    id,
    name,
    desired_signals: { ...ALL_RED_SIGNALS },
    actual_signals: { ...UNKNOWN_SIGNALS },
    mode: MODES.DEGRADED,
    fault_lockout: true,
    fault_reason: 'INITIAL_ALL_RED_VERIFICATION',
    phase_state: PHASE_STATES.FAULT_RECOVERY,
    active_direction: null,
    target_direction: null,
    last_green_direction: null,
    yellow_confirmed_at: null,
    all_red_confirmed_at: null,
    green_confirmed_at: null,
    manual_direction: null,
    manual_expires_at: null,
    pending_command: null,
    controller_response_mode: CONTROLLER_MODES.AUTO_ACK,
    controller_delay_ms: 20,
    controller_online: true,
    revision: 0,
    created_at: nowIso,
    updated_at: nowIso
  };

  const auditEvents = [];
  const effects = [];
  auditEvents.push(
    makeAudit(
      state,
      'SYSTEM',
      'JUNCTION_CREATED',
      'ALL',
      { id, name },
      nowIso
    )
  );
  issueControllerCommand(
    state,
    ALL_RED_SIGNALS,
    'INITIAL_ALL_RED_VERIFICATION',
    nowIso,
    auditEvents,
    effects
  );

  return { nextState: state, auditEvents, effects };
}

/**
 * Conservative crash/startup recovery:
 * Preserves queues, sequences, and mode intent (except active manual/pending timers),
 * marks physical state UNKNOWN, enters DEGRADED, and requests ALL_RED confirmation.
 */
export function recoverFromRestart(rawState, nowIso) {
  const state = cloneState(rawState);
  const auditEvents = [];
  const effects = [];

  state.actual_signals = { ...UNKNOWN_SIGNALS };
  state.desired_signals = { ...ALL_RED_SIGNALS };
  state.pending_command = null;
  state.yellow_confirmed_at = null;
  state.all_red_confirmed_at = null;
  state.green_confirmed_at = null;
  state.active_direction = null;
  state.target_direction = null;
  state.manual_direction = null;
  state.manual_expires_at = null;

  const preserveFault =
    state.fault_lockout && !AUTO_RECOVERABLE_FAULTS.has(state.fault_reason)
      ? state.fault_reason
      : 'STARTUP_RECOVERY';

  state.fault_lockout = true;
  state.fault_reason = preserveFault;
  state.mode = MODES.DEGRADED;
  state.phase_state = PHASE_STATES.FAULT_RECOVERY;
  state.updated_at = nowIso;
  state.revision += 1;

  auditEvents.push(
    makeAudit(
      state,
      'SYSTEM',
      'STARTUP_RECOVERY_INITIATED',
      'ALL',
      { fault_reason: preserveFault },
      nowIso
    )
  );

  if (state.controller_response_mode !== CONTROLLER_MODES.OFFLINE) {
    issueControllerCommand(
      state,
      ALL_RED_SIGNALS,
      `STARTUP_RECOVERY:${preserveFault}`,
      nowIso,
      auditEvents,
      effects
    );
  }

  return { nextState: state, auditEvents, effects };
}

/**
 * Applies a validated telemetry event (VEHICLE_ARRIVED or VEHICLE_CLEARED) purely.
 */
export function applyTelemetryEvent(rawState, rawVehicles, sequenceMap, event, nowIso) {
  const state = cloneState(rawState);
  const vehicles = rawVehicles.map((v) => ({ ...v }));
  const auditEvents = [];
  const effects = [];

  const direction = normalizeDirection(event.direction);
  const vehicleType = validateVehicleType(event.vehicle_type);
  parseIsoTimestamp(event.timestamp, 'timestamp');

  if (!Number.isInteger(event.sequence_no) || event.sequence_no < 1) {
    throw new DomainError('INVALID_SEQUENCE', 'sequence_no must be an integer >= 1.');
  }

  const lastSeq = sequenceMap.get(event.vehicle_id) ?? 0;
  if (event.sequence_no <= lastSeq) {
    throw new DomainError(
      'STALE_SEQUENCE',
      `Stale sequence_no ${event.sequence_no} for vehicle "${event.vehicle_id}" (last seen ${lastSeq}).`,
      409,
      { vehicle_id: event.vehicle_id, sequence_no: event.sequence_no, last_sequence_no: lastSeq }
    );
  }

  const sequenceGap = lastSeq > 0 ? event.sequence_no > lastSeq + 1 : event.sequence_no > 1;
  const existingIdx = vehicles.findIndex((v) => v.vehicle_id === event.vehicle_id);

  if (event.event_type === 'VEHICLE_ARRIVED') {
    if (existingIdx !== -1) {
      throw new DomainError(
        'VEHICLE_ALREADY_ACTIVE',
        `Vehicle "${event.vehicle_id}" is already active in queue.`,
        409
      );
    }

    const record = {
      junction_id: state.id,
      vehicle_id: event.vehicle_id,
      vehicle_type: vehicleType,
      direction,
      sequence_no: event.sequence_no,
      arrived_at: event.timestamp
    };
    vehicles.push(record);

    // Emergency preempts any active manual lease immediately (clearance timers remain untouched)
    if (vehicleType === VEHICLE_TYPES.EMERGENCY && state.mode === MODES.MANUAL) {
      state.manual_direction = null;
      state.manual_expires_at = null;
      auditEvents.push(
        makeAudit(
          state,
          'COMMAND',
          'MANUAL_CANCELED_BY_EMERGENCY',
          direction,
          { vehicle_id: event.vehicle_id },
          nowIso
        )
      );
    }

    auditEvents.push(
      makeAudit(
        state,
        'TELEMETRY',
        'VEHICLE_ARRIVED',
        direction,
        {
          event_id: event.event_id,
          vehicle_id: event.vehicle_id,
          vehicle_type: vehicleType,
          sequence_no: event.sequence_no,
          sequence_gap: sequenceGap
        },
        nowIso
      )
    );
  } else if (event.event_type === 'VEHICLE_CLEARED') {
    if (existingIdx === -1) {
      throw new DomainError(
        'VEHICLE_NOT_ACTIVE',
        `Cannot clear unknown or inactive vehicle "${event.vehicle_id}".`,
        409
      );
    }
    const existing = vehicles[existingIdx];
    if (existing.direction !== direction || existing.vehicle_type !== vehicleType) {
      throw new DomainError(
        'VEHICLE_METADATA_MISMATCH',
        `Vehicle "${event.vehicle_id}" metadata mismatch on clearance.`,
        409,
        { expected: { direction: existing.direction, vehicle_type: existing.vehicle_type } }
      );
    }

    vehicles.splice(existingIdx, 1);
    auditEvents.push(
      makeAudit(
        state,
        'TELEMETRY',
        'VEHICLE_CLEARED',
        direction,
        {
          event_id: event.event_id,
          vehicle_id: event.vehicle_id,
          vehicle_type: vehicleType,
          sequence_no: event.sequence_no,
          sequence_gap: sequenceGap
        },
        nowIso
      )
    );
  } else {
    throw new DomainError('INVALID_EVENT_TYPE', `Unsupported event_type "${event.event_type}".`);
  }

  state.updated_at = nowIso;
  advancePhaseMachine(state, vehicles, nowIso, auditEvents, effects);

  return {
    nextState: state,
    nextVehicles: vehicles,
    sequenceUpdate: { vehicle_id: event.vehicle_id, last_sequence_no: event.sequence_no },
    sequenceGap,
    auditEvents,
    effects
  };
}

/**
 * Applies an operator intent command:
 *   MANUAL_GREEN_REQUEST | RETURN_TO_AUTOMATIC | CLEAR_FAULT
 */
export function applyOperatorCommand(rawState, activeVehicles, payload, nowIso) {
  const state = cloneState(rawState);
  const auditEvents = [];
  const effects = [];
  const nowMs = Date.parse(nowIso);

  if (payload.command === 'MANUAL_GREEN_REQUEST') {
    const requestedDirection = normalizeDirection(payload.direction);

    if (state.fault_lockout) {
      throw new DomainError(
        'FAULT_LOCKOUT',
        `Cannot grant manual green while junction is DEGRADED (${state.fault_reason}).`,
        409
      );
    }

    const activeEmergency = findOldestEmergencyVehicle(activeVehicles);
    if (activeEmergency) {
      throw new DomainError(
        'EMERGENCY_ACTIVE',
        `Manual request blocked: active emergency vehicle "${activeEmergency.vehicle_id}" has priority.`,
        409
      );
    }

    const manualActive =
      state.mode === MODES.MANUAL &&
      state.manual_expires_at &&
      nowMs < Date.parse(state.manual_expires_at);

    if (manualActive && state.manual_direction !== requestedDirection) {
      throw new DomainError(
        'MANUAL_CONFLICT',
        `Manual lease already active for ${state.manual_direction} until ${state.manual_expires_at}.`,
        409,
        { active_direction: state.manual_direction, expires_at: state.manual_expires_at }
      );
    }

    state.mode = MODES.MANUAL;
    state.manual_direction = requestedDirection;
    state.manual_expires_at = addMsIso(nowIso, TIMINGS.MANUAL_LEASE_MS);
    state.revision += 1;
    state.updated_at = nowIso;

    auditEvents.push(
      makeAudit(
        state,
        'COMMAND',
        manualActive ? 'MANUAL_LEASE_REFRESHED' : 'MANUAL_GREEN_REQUESTED',
        requestedDirection,
        {
          operator_id: payload.operator_id || 'operator',
          expires_at: state.manual_expires_at
        },
        nowIso
      )
    );

    advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects);
    return { nextState: state, auditEvents, effects };
  }

  if (payload.command === 'RETURN_TO_AUTOMATIC') {
    if (state.fault_lockout) {
      throw new DomainError(
        'FAULT_LOCKOUT',
        `Junction is DEGRADED (${state.fault_reason}); use CLEAR_FAULT after ALL_RED verification.`,
        409
      );
    }

    const prevDir = state.manual_direction;
    state.manual_direction = null;
    state.manual_expires_at = null;
    state.mode = findOldestEmergencyVehicle(activeVehicles) ? MODES.EMERGENCY : MODES.AUTOMATIC;
    state.revision += 1;
    state.updated_at = nowIso;

    auditEvents.push(
      makeAudit(
        state,
        'COMMAND',
        'RETURN_TO_AUTOMATIC',
        prevDir || 'ALL',
        { operator_id: payload.operator_id || 'operator' },
        nowIso
      )
    );

    advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects);
    return { nextState: state, auditEvents, effects };
  }

  if (payload.command === 'CLEAR_FAULT') {
    if (!state.fault_lockout) {
      return { nextState: state, auditEvents, effects };
    }
    if (state.controller_response_mode === CONTROLLER_MODES.OFFLINE || !state.controller_online) {
      throw new DomainError(
        'RECOVERY_NOT_READY',
        'Controller is OFFLINE; restore controller connectivity before clearing fault.',
        409
      );
    }
    if (state.pending_command) {
      throw new DomainError(
        'RECOVERY_NOT_READY',
        'Waiting for pending ALL_RED controller ACK before clearing fault.',
        409
      );
    }

    // If actual signals are not yet confirmed ALL_RED, issue ALL_RED verification command first
    if (!signalsEqual(state.actual_signals, ALL_RED_SIGNALS)) {
      state.updated_at = nowIso;
      issueControllerCommand(
        state,
        ALL_RED_SIGNALS,
        'RECOVERY_ALL_RED_REQUEST',
        nowIso,
        auditEvents,
        effects
      );
      throw new DomainError(
        'RECOVERY_VERIFICATION_STARTED',
        'Requested ALL_RED confirmation from controller. Wait for ACK + 2s clearance, then retry CLEAR_FAULT.',
        409,
        { verification_command_issued: true }
      );
    }

    const redMs = state.all_red_confirmed_at ? Date.parse(state.all_red_confirmed_at) : 0;
    if (nowMs - redMs < TIMINGS.ALL_RED_CLEARANCE_MS) {
      throw new DomainError(
        'RECOVERY_NOT_READY',
        `ALL_RED clearance in progress (${Math.max(0, TIMINGS.ALL_RED_CLEARANCE_MS - (nowMs - redMs))}ms remaining).`,
        409
      );
    }

    const clearedReason = state.fault_reason;
    state.fault_lockout = false;
    state.fault_reason = null;
    state.phase_state = PHASE_STATES.IDLE_ALL_RED;
    state.active_direction = null;
    state.target_direction = null;
    state.mode = MODES.AUTOMATIC;
    state.revision += 1;
    state.updated_at = nowIso;

    auditEvents.push(
      makeAudit(
        state,
        'RECOVERY',
        'FAULT_CLEARED',
        'ALL',
        { cleared_reason: clearedReason, operator_id: payload.operator_id || 'operator' },
        nowIso
      )
    );

    advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects);
    return { nextState: state, auditEvents, effects };
  }

  throw new DomainError('INVALID_COMMAND', `Unsupported command "${payload.command}".`);
}

/**
 * Applies a correlated controller response (ACK / NACK / OFFLINE) to the state machine.
 * Stale or mismatched command_ids cannot mutate state and are audited safely.
 */
export function applyControllerResponse(rawState, activeVehicles, response, nowIso) {
  const state = cloneState(rawState);
  const auditEvents = [];
  const effects = [];

  if (response.status === 'ACK' && response.actual_signals && !isSignalPairSafe(response.actual_signals)) {
    // Unsafe physical report immediately forces fault lockout
    state.controller_online = true;
    state.actual_signals = { ...UNKNOWN_SIGNALS };
    state.updated_at = nowIso;
    enterFaultLockout(
      state,
      'UNSAFE_CONTROLLER_REPORT',
      { reported_signals: response.actual_signals, command_id: response.command_id },
      nowIso,
      auditEvents,
      effects
    );
    return { nextState: state, applied: true, auditEvents, effects };
  }

  const pending = state.pending_command;
  if (!pending || pending.command_id !== response.command_id) {
    // Stale or unknown command correlation ID: never mutate signal state
    auditEvents.push(
      makeAudit(
        state,
        'CONTROLLER',
        'STALE_ACK_IGNORED',
        'ALL',
        {
          received_command_id: response.command_id,
          expected_command_id: pending ? pending.command_id : null,
          status: response.status
        },
        nowIso
      )
    );
    return { nextState: state, applied: false, stale: true, auditEvents, effects };
  }

  if (response.status === 'OFFLINE') {
    state.controller_online = false;
    state.actual_signals = { ...UNKNOWN_SIGNALS };
    state.updated_at = nowIso;
    enterFaultLockout(
      state,
      'CONTROLLER_OFFLINE',
      { command_id: response.command_id },
      nowIso,
      auditEvents,
      effects,
      false // Do not spin issuing commands while controller is offline
    );
    return { nextState: state, applied: true, auditEvents, effects };
  }

  if (response.status === 'NACK') {
    state.controller_online = true;
    state.updated_at = nowIso;
    const wasAlreadyRequestingFaultRed =
      state.fault_lockout && signalsEqual(pending.target_signals, ALL_RED_SIGNALS);
    enterFaultLockout(
      state,
      'CONTROLLER_NACK',
      { command_id: response.command_id, target_signals: pending.target_signals },
      nowIso,
      auditEvents,
      effects,
      !wasAlreadyRequestingFaultRed
    );
    return { nextState: state, applied: true, auditEvents, effects };
  }

  if (response.status === 'ACK') {
    state.controller_online = true;
    if (!signalsEqual(response.actual_signals, pending.target_signals)) {
      // Mismatched actual signals on ACK -> degraded safety lockout
      state.actual_signals = response.actual_signals ? { ...response.actual_signals } : { ...UNKNOWN_SIGNALS };
      state.updated_at = nowIso;
      const wasFaultRed = state.fault_lockout && signalsEqual(pending.target_signals, ALL_RED_SIGNALS);
      enterFaultLockout(
        state,
        'SIGNAL_MISMATCH',
        {
          command_id: response.command_id,
          expected: pending.target_signals,
          reported: response.actual_signals
        },
        nowIso,
        auditEvents,
        effects,
        !wasFaultRed
      );
      return { nextState: state, applied: true, auditEvents, effects };
    }

    // Valid matching ACK! Update actual_signals and start clearance/hold clocks from THIS confirmed timestamp
    state.actual_signals = { ...response.actual_signals };
    state.pending_command = null;
    state.updated_at = nowIso;

    if (signalsEqual(state.actual_signals, ALL_RED_SIGNALS)) {
      state.all_red_confirmed_at = nowIso;
      auditEvents.push(
        makeAudit(
          state,
          'PHASE',
          'ALL_RED_CONFIRMED',
          'ALL',
          { command_id: response.command_id, actual_signals: state.actual_signals },
          nowIso
        )
      );
    } else if (
      state.actual_signals.NS === SIGNAL_COLORS.YELLOW ||
      state.actual_signals.EW === SIGNAL_COLORS.YELLOW
    ) {
      state.yellow_confirmed_at = nowIso;
      auditEvents.push(
        makeAudit(
          state,
          'PHASE',
          'YELLOW_CONFIRMED',
          state.active_direction,
          { command_id: response.command_id, actual_signals: state.actual_signals },
          nowIso
        )
      );
    } else if (
      state.actual_signals.NS === SIGNAL_COLORS.GREEN ||
      state.actual_signals.EW === SIGNAL_COLORS.GREEN
    ) {
      const greenDir = state.actual_signals.NS === SIGNAL_COLORS.GREEN ? 'NS' : 'EW';
      state.phase_state = PHASE_STATES.ACTIVE_GREEN;
      state.active_direction = greenDir;
      state.last_green_direction = greenDir;
      state.green_confirmed_at = nowIso;
      auditEvents.push(
        makeAudit(
          state,
          'PHASE',
          'GREEN_CONFIRMED',
          greenDir,
          { command_id: response.command_id, actual_signals: state.actual_signals },
          nowIso
        )
      );
    }

    advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects);
    return { nextState: state, applied: true, auditEvents, effects };
  }

  throw new DomainError('INVALID_CONTROLLER_STATUS', `Unsupported status "${response.status}".`);
}

/**
 * Advances timed invariants (ACK timeout, 5s yellow, 2s all-red, manual expiry, max green).
 * Called by serialized timer ticks; completely deterministic with injected nowIso.
 */
export function applyTick(rawState, activeVehicles, nowIso) {
  const state = cloneState(rawState);
  const auditEvents = [];
  const effects = [];
  const nowMs = Date.parse(nowIso);

  if (state.pending_command && nowMs >= Date.parse(state.pending_command.timeout_at)) {
    const timedOutCmd = state.pending_command;
    const wasFaultRed = state.fault_lockout && signalsEqual(timedOutCmd.target_signals, ALL_RED_SIGNALS);
    state.controller_online = false;
    state.actual_signals = { ...UNKNOWN_SIGNALS };
    state.updated_at = nowIso;
    enterFaultLockout(
      state,
      'ACK_TIMEOUT',
      { command_id: timedOutCmd.command_id, target_signals: timedOutCmd.target_signals },
      nowIso,
      auditEvents,
      effects,
      !wasFaultRed
    );
    return { nextState: state, auditEvents, effects };
  }

  state.updated_at = nowIso;
  advancePhaseMachine(state, activeVehicles, nowIso, auditEvents, effects);
  return { nextState: state, auditEvents, effects };
}
