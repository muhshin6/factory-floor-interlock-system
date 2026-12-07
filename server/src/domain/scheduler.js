import {
  DIRECTIONS,
  MODES,
  PHASE_STATES,
  PRIORITY_WEIGHTS,
  TIMINGS,
  VEHICLE_TYPES
} from './constants.js';
import { oppositeDirection } from './validators.js';

/**
 * Computes deterministic priority score for a waiting vehicle queue in one direction.
 *
 * Formula (documented in README & API):
 *   score = queueCount
 *         + sum(PRIORITY_WEIGHT[vehicle_type])   // TRUCK=6, FORKLIFT=3, EMPLOYEE_VEHICLE=1
 *         + (oldestWaitSeconds / 5)
 *         + (oldestWaitSeconds >= 60 ? 20 : 0)   // Starvation protection boost
 */
export function computeDirectionScore(vehicles, nowMs) {
  if (!Array.isArray(vehicles) || vehicles.length === 0) {
    return {
      count: 0,
      priorityWeightSum: 0,
      oldestWaitSeconds: 0,
      waitScore: 0,
      starvationBoost: 0,
      totalScore: 0,
      hasEmergency: false
    };
  }

  let priorityWeightSum = 0;
  let oldestArrivedMs = Infinity;
  let hasEmergency = false;

  for (const vehicle of vehicles) {
    if (vehicle.vehicle_type === VEHICLE_TYPES.EMERGENCY) {
      hasEmergency = true;
    }
    priorityWeightSum += PRIORITY_WEIGHTS[vehicle.vehicle_type] ?? 1;
    const arrivedMs = Date.parse(vehicle.arrived_at);
    if (Number.isFinite(arrivedMs) && arrivedMs < oldestArrivedMs) {
      oldestArrivedMs = arrivedMs;
    }
  }

  const oldestWaitMs = Number.isFinite(oldestArrivedMs) ? Math.max(0, nowMs - oldestArrivedMs) : 0;
  const oldestWaitSeconds = oldestWaitMs / 1000;
  const waitScore = oldestWaitSeconds / 5;
  const starvationBoost = oldestWaitMs >= TIMINGS.STARVATION_THRESHOLD_MS ? TIMINGS.STARVATION_BOOST : 0;
  const count = vehicles.length;
  const totalScore = Number((count + priorityWeightSum + waitScore + starvationBoost).toFixed(3));

  return {
    count,
    priorityWeightSum,
    oldestWaitSeconds: Number(oldestWaitSeconds.toFixed(2)),
    waitScore: Number(waitScore.toFixed(3)),
    starvationBoost,
    totalScore,
    hasEmergency
  };
}

/**
 * Picks the deterministic oldest emergency vehicle across both directions.
 * Tie-break: earliest arrived_at -> lowest sequence_no -> vehicle_id -> NS before EW.
 */
export function findOldestEmergencyVehicle(activeVehicles) {
  const emergencies = activeVehicles.filter(
    (v) => v.vehicle_type === VEHICLE_TYPES.EMERGENCY
  );
  if (emergencies.length === 0) return null;

  emergencies.sort((a, b) => {
    const aMs = Date.parse(a.arrived_at);
    const bMs = Date.parse(b.arrived_at);
    if (aMs !== bMs) return aMs - bMs;
    if (a.sequence_no !== b.sequence_no) return a.sequence_no - b.sequence_no;
    if (a.vehicle_id !== b.vehicle_id) return a.vehicle_id.localeCompare(b.vehicle_id);
    return a.direction === 'NS' ? -1 : 1;
  });

  return emergencies[0];
}

/**
 * Groups active vehicles by direction ('NS' and 'EW').
 */
export function groupVehiclesByDirection(activeVehicles) {
  const grouped = { NS: [], EW: [] };
  for (const vehicle of activeVehicles) {
    if (grouped[vehicle.direction]) {
      grouped[vehicle.direction].push(vehicle);
    }
  }
  return grouped;
}

/**
 * Determines the effective mode and target green direction according to the strict
 * arbitration hierarchy:
 *   1. FAULT_LOCKOUT (DEGRADED)
 *   2. EMERGENCY preemption (oldest active emergency first)
 *   3. MANUAL lease (until manual_expires_at)
 *   4. AUTOMATIC scoring with min/max green & starvation protection
 */
export function arbitrateTargetDirection(state, activeVehicles, nowMs) {
  const grouped = groupVehiclesByDirection(activeVehicles);
  const scoring = {
    NS: computeDirectionScore(grouped.NS, nowMs),
    EW: computeDirectionScore(grouped.EW, nowMs)
  };

  if (state.fault_lockout) {
    return {
      effectiveMode: MODES.DEGRADED,
      targetDirection: null,
      reason: state.fault_reason || 'FAULT_LOCKOUT',
      scoring
    };
  }

  const oldestEmergency = findOldestEmergencyVehicle(activeVehicles);
  if (oldestEmergency) {
    return {
      effectiveMode: MODES.EMERGENCY,
      targetDirection: oldestEmergency.direction,
      reason: `EMERGENCY_VEHICLE:${oldestEmergency.vehicle_id}`,
      scoring
    };
  }

  if (
    state.mode === MODES.MANUAL &&
    state.manual_direction &&
    state.manual_expires_at &&
    nowMs < Date.parse(state.manual_expires_at)
  ) {
    return {
      effectiveMode: MODES.MANUAL,
      targetDirection: state.manual_direction,
      reason: 'MANUAL_LEASE_ACTIVE',
      scoring
    };
  }

  // AUTOMATIC scheduling
  const nsScore = scoring.NS.totalScore;
  const ewScore = scoring.EW.totalScore;

  // If currently holding an active green, enforce min green, max green, and hysteresis
  if (state.phase_state === PHASE_STATES.ACTIVE_GREEN && state.active_direction) {
    const curr = state.active_direction;
    const opp = oppositeDirection(curr);
    const currScore = scoring[curr].totalScore;
    const oppScore = scoring[opp].totalScore;
    const greenConfirmedMs = state.green_confirmed_at ? Date.parse(state.green_confirmed_at) : nowMs;
    const greenElapsedMs = Math.max(0, nowMs - greenConfirmedMs);

    // If opposing queue is empty, hold current green to avoid pointless transitions
    if (scoring[opp].count === 0) {
      return {
        effectiveMode: MODES.AUTOMATIC,
        targetDirection: curr,
        reason: 'AUTO_HOLD_OPPOSITE_EMPTY',
        scoring
      };
    }

    // Never preempt automatic green before MIN_GREEN_MS
    if (greenElapsedMs < TIMINGS.MIN_GREEN_MS) {
      return {
        effectiveMode: MODES.AUTOMATIC,
        targetDirection: curr,
        reason: 'AUTO_MIN_GREEN_HOLD',
        scoring
      };
    }

    // Force switch at MAX_GREEN_MS when opposing queue is waiting
    if (greenElapsedMs >= TIMINGS.MAX_GREEN_MS) {
      return {
        effectiveMode: MODES.AUTOMATIC,
        targetDirection: opp,
        reason: 'AUTO_MAX_GREEN_SWITCH',
        scoring
      };
    }

    // Switch only on strictly higher score (equality keeps current direction -> no oscillation)
    if (oppScore > currScore) {
      return {
        effectiveMode: MODES.AUTOMATIC,
        targetDirection: opp,
        reason: 'AUTO_HIGHER_SCORE_SWITCH',
        scoring
      };
    }

    return {
      effectiveMode: MODES.AUTOMATIC,
      targetDirection: curr,
      reason: 'AUTO_SCORE_HOLD',
      scoring
    };
  }

  // When IDLE_ALL_RED or CLEARING, choose highest non-zero queue score
  if (nsScore === 0 && ewScore === 0) {
    return {
      effectiveMode: MODES.AUTOMATIC,
      targetDirection: null,
      reason: 'AUTO_NO_WAITING_VEHICLES',
      scoring
    };
  }

  if (nsScore > ewScore) {
    return {
      effectiveMode: MODES.AUTOMATIC,
      targetDirection: 'NS',
      reason: 'AUTO_HIGHEST_SCORE',
      scoring
    };
  }

  if (ewScore > nsScore) {
    return {
      effectiveMode: MODES.AUTOMATIC,
      targetDirection: 'EW',
      reason: 'AUTO_HIGHEST_SCORE',
      scoring
    };
  }

  // Exact score tie: compare oldest wait, then alternate from last_green_direction
  if (scoring.NS.oldestWaitSeconds !== scoring.EW.oldestWaitSeconds) {
    const winner = scoring.NS.oldestWaitSeconds > scoring.EW.oldestWaitSeconds ? 'NS' : 'EW';
    return {
      effectiveMode: MODES.AUTOMATIC,
      targetDirection: winner,
      reason: 'AUTO_TIE_BREAK_OLDEST_WAIT',
      scoring
    };
  }

  const alternate = state.last_green_direction === 'NS' ? 'EW' : DIRECTIONS[0];
  return {
    effectiveMode: MODES.AUTOMATIC,
    targetDirection: alternate,
    reason: 'AUTO_TIE_BREAK_ALTERNATE',
    scoring
  };
}

