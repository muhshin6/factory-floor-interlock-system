import {
  DIRECTION_ALIASES,
  SIGNAL_COLORS,
  VEHICLE_TYPES
} from './constants.js';
import { DomainError } from './errors.js';

/**
 * Normalizes a compass or axis direction into canonical 'NS' or 'EW'.
 * Throws DomainError(400) for invalid values.
 */
export function normalizeDirection(rawDirection) {
  if (typeof rawDirection !== 'string') {
    throw new DomainError('INVALID_DIRECTION', 'Direction must be a string.');
  }
  const normalized = DIRECTION_ALIASES[rawDirection.trim().toUpperCase()];
  if (!normalized) {
    throw new DomainError(
      'INVALID_DIRECTION',
      `Unsupported direction "${rawDirection}". Expected NORTH, SOUTH, NS, EAST, WEST, or EW.`
    );
  }
  return normalized;
}

/**
 * Returns the opposing axis ('EW' for 'NS', 'NS' for 'EW').
 */
export function oppositeDirection(direction) {
  return direction === 'NS' ? 'EW' : 'NS';
}

/**
 * Validates that a signal pair represents one of the 5 safe physical traffic combinations.
 * Never permits simultaneous GREEN/YELLOW across opposing axes.
 */
export function isSignalPairSafe(signals) {
  if (!signals || typeof signals !== 'object') return false;
  const { NS, EW } = signals;
  if (NS === SIGNAL_COLORS.RED && EW === SIGNAL_COLORS.RED) return true;
  if (NS === SIGNAL_COLORS.GREEN && EW === SIGNAL_COLORS.RED) return true;
  if (NS === SIGNAL_COLORS.YELLOW && EW === SIGNAL_COLORS.RED) return true;
  if (NS === SIGNAL_COLORS.RED && EW === SIGNAL_COLORS.GREEN) return true;
  if (NS === SIGNAL_COLORS.RED && EW === SIGNAL_COLORS.YELLOW) return true;
  return false;
}

/**
 * Asserts the core safety invariant on a desired or reported signal pair.
 */
export function assertSignalPairSafe(signals, context = 'signal state') {
  if (!isSignalPairSafe(signals)) {
    throw new DomainError(
      'UNSAFE_SIGNAL_COMBINATION',
      `Unsafe ${context}: NS=${signals?.NS}, EW=${signals?.EW}`,
      409,
      { signals }
    );
  }
}

/**
 * Checks whether two signal objects have identical NS and EW values.
 */
export function signalsEqual(a, b) {
  return Boolean(a && b && a.NS === b.NS && a.EW === b.EW);
}

/**
 * Builds desired signals object for a direction and color ('GREEN' | 'YELLOW' | 'RED').
 */
export function buildSignalsForDirection(direction, color) {
  if (color === SIGNAL_COLORS.RED) {
    return { NS: SIGNAL_COLORS.RED, EW: SIGNAL_COLORS.RED };
  }
  if (direction === 'NS') {
    return { NS: color, EW: SIGNAL_COLORS.RED };
  }
  if (direction === 'EW') {
    return { NS: SIGNAL_COLORS.RED, EW: color };
  }
  throw new DomainError('INVALID_DIRECTION', `Invalid direction "${direction}"`);
}

/**
 * Validates ISO-8601 timestamp string and returns epoch milliseconds.
 */
export function parseIsoTimestamp(isoString, fieldName = 'timestamp') {
  if (typeof isoString !== 'string' || !isoString.trim()) {
    throw new DomainError('INVALID_TIMESTAMP', `${fieldName} must be an ISO-8601 string.`);
  }
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) {
    throw new DomainError('INVALID_TIMESTAMP', `Invalid ISO-8601 ${fieldName}: "${isoString}".`);
  }
  return ms;
}

/**
 * Validates telemetry vehicle_type against allowed domain enum.
 */
export function validateVehicleType(rawType) {
  if (typeof rawType !== 'string' || !VEHICLE_TYPES[rawType]) {
    throw new DomainError(
      'INVALID_VEHICLE_TYPE',
      `Unsupported vehicle_type "${rawType}". Expected EMERGENCY, TRUCK, FORKLIFT, or EMPLOYEE_VEHICLE.`
    );
  }
  return rawType;
}

