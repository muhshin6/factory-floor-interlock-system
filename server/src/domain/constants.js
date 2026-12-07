/**
 * Domain constants for the Factory Floor Traffic & Bay Interlock state machine.
 * Production safety timings are never shortened in runtime code; unit tests inject timestamps.
 */

export const DIRECTIONS = Object.freeze(['NS', 'EW']);

export const DIRECTION_ALIASES = Object.freeze({
  NORTH: 'NS',
  SOUTH: 'NS',
  NS: 'NS',
  EAST: 'EW',
  WEST: 'EW',
  EW: 'EW'
});

export const SIGNAL_COLORS = Object.freeze({
  RED: 'RED',
  YELLOW: 'YELLOW',
  GREEN: 'GREEN',
  UNKNOWN: 'UNKNOWN'
});

export const ALL_RED_SIGNALS = Object.freeze({ NS: 'RED', EW: 'RED' });
export const UNKNOWN_SIGNALS = Object.freeze({ NS: 'UNKNOWN', EW: 'UNKNOWN' });

export const VEHICLE_TYPES = Object.freeze({
  EMERGENCY: 'EMERGENCY',
  TRUCK: 'TRUCK',
  FORKLIFT: 'FORKLIFT',
  EMPLOYEE_VEHICLE: 'EMPLOYEE_VEHICLE'
});

export const PRIORITY_WEIGHTS = Object.freeze({
  EMERGENCY: 100,
  TRUCK: 6,
  FORKLIFT: 3,
  EMPLOYEE_VEHICLE: 1
});

export const MODES = Object.freeze({
  AUTOMATIC: 'AUTOMATIC',
  MANUAL: 'MANUAL',
  EMERGENCY: 'EMERGENCY',
  DEGRADED: 'DEGRADED'
});

export const PHASE_STATES = Object.freeze({
  IDLE_ALL_RED: 'IDLE_ALL_RED',
  PENDING_GREEN: 'PENDING_GREEN',
  ACTIVE_GREEN: 'ACTIVE_GREEN',
  CLEARING_YELLOW: 'CLEARING_YELLOW',
  CLEARING_ALL_RED: 'CLEARING_ALL_RED',
  FAULT_RECOVERY: 'FAULT_RECOVERY'
});

export const CONTROLLER_MODES = Object.freeze({
  AUTO_ACK: 'AUTO_ACK',
  MANUAL: 'MANUAL',
  OFFLINE: 'OFFLINE'
});

export const TIMINGS = Object.freeze({
  YELLOW_CLEARANCE_MS: 5000,
  ALL_RED_CLEARANCE_MS: 2000,
  ACK_TIMEOUT_MS: 3000,
  MANUAL_LEASE_MS: 30000,
  MIN_GREEN_MS: 5000,
  MAX_GREEN_MS: 25000,
  STARVATION_THRESHOLD_MS: 60000,
  STARVATION_BOOST: 20
});

export const AUTO_RECOVERABLE_FAULTS = new Set([
  'STARTUP_RECOVERY',
  'INITIAL_ALL_RED_VERIFICATION'
]);

