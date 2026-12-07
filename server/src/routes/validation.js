import { CONTROLLER_MODES, SIGNAL_COLORS } from '../domain/constants.js';
import { DomainError } from '../domain/errors.js';
import { isSignalPairSafe } from '../domain/validators.js';

const FORBIDDEN_RAW_SIGNAL_KEYS = [
  'signals',
  'desired_signals',
  'actual_signals',
  'light',
  'color',
  'phase',
  'ns',
  'ew',
  'NS',
  'EW',
  'state'
];

export function rejectRawSignalFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DomainError('INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }
  for (const key of FORBIDDEN_RAW_SIGNAL_KEYS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      throw new DomainError(
        'RAW_SIGNAL_WRITE_FORBIDDEN',
        `Direct raw signal field "${key}" is forbidden. Submit intent commands or telemetry events only.`
      );
    }
  }
}

export function validateCreateJunctionBody(body) {
  rejectRawSignalFields(body);
  const { id, name } = body;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{2,40}$/.test(id.trim())) {
    throw new DomainError(
      'INVALID_JUNCTION_ID',
      'Junction id must be 2–40 characters using letters, numbers, "-" or "_".'
    );
  }
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
    throw new DomainError(
      'INVALID_JUNCTION_NAME',
      'Junction name must be 2–100 characters.'
    );
  }
  return { id: id.trim(), name: name.trim() };
}

export function validateTelemetryBody(body) {
  rejectRawSignalFields(body);
  const required = [
    'event_id',
    'junction_id',
    'event_type',
    'vehicle_id',
    'vehicle_type',
    'direction',
    'sequence_no',
    'timestamp'
  ];
  for (const field of required) {
    if (body[field] === undefined || body[field] === null || body[field] === '') {
      throw new DomainError('MISSING_FIELD', `Field "${field}" is required.`);
    }
  }

  if (typeof body.event_id !== 'string' || body.event_id.trim().length > 80) {
    throw new DomainError('INVALID_EVENT_ID', 'event_id must be a non-empty string (max 80 chars).');
  }
  if (typeof body.junction_id !== 'string' || body.junction_id.trim().length > 40) {
    throw new DomainError('INVALID_JUNCTION_ID', 'junction_id must be a valid string.');
  }
  if (typeof body.vehicle_id !== 'string' || body.vehicle_id.trim().length > 60) {
    throw new DomainError('INVALID_VEHICLE_ID', 'vehicle_id must be a non-empty string (max 60 chars).');
  }

  return {
    event_id: body.event_id.trim(),
    junction_id: body.junction_id.trim(),
    event_type: body.event_type,
    vehicle_id: body.vehicle_id.trim(),
    vehicle_type: body.vehicle_type,
    direction: body.direction,
    sequence_no: body.sequence_no,
    timestamp: body.timestamp
  };
}

export function validateCommandBody(body) {
  rejectRawSignalFields(body);
  if (typeof body.command !== 'string' || !body.command.trim()) {
    throw new DomainError('MISSING_FIELD', 'Field "command" is required.');
  }
  const command = body.command.trim();
  if (!['MANUAL_GREEN_REQUEST', 'RETURN_TO_AUTOMATIC', 'CLEAR_FAULT'].includes(command)) {
    throw new DomainError(
      'INVALID_COMMAND',
      `Unsupported command "${command}". Expected MANUAL_GREEN_REQUEST, RETURN_TO_AUTOMATIC, or CLEAR_FAULT.`
    );
  }
  if (command === 'MANUAL_GREEN_REQUEST' && typeof body.direction !== 'string') {
    throw new DomainError('MISSING_FIELD', 'Field "direction" is required for MANUAL_GREEN_REQUEST.');
  }
  return {
    command,
    direction: body.direction,
    operator_id: typeof body.operator_id === 'string' ? body.operator_id.trim().slice(0, 60) : 'operator'
  };
}

export function validateControllerModeBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DomainError('INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }
  if (typeof body.junction_id !== 'string' || !body.junction_id.trim()) {
    throw new DomainError('MISSING_FIELD', 'Field "junction_id" is required.');
  }
  if (!CONTROLLER_MODES[body.response_mode]) {
    throw new DomainError(
      'INVALID_CONTROLLER_MODE',
      'response_mode must be AUTO_ACK, MANUAL, or OFFLINE.'
    );
  }
  let autoDelay = 20;
  if (body.auto_delay_ms !== undefined) {
    if (!Number.isInteger(body.auto_delay_ms) || body.auto_delay_ms < 0 || body.auto_delay_ms > 10000) {
      throw new DomainError('INVALID_DELAY', 'auto_delay_ms must be an integer between 0 and 10000.');
    }
    autoDelay = body.auto_delay_ms;
  }
  return {
    junction_id: body.junction_id.trim(),
    response_mode: body.response_mode,
    auto_delay_ms: autoDelay
  };
}

export function validateControllerAckBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new DomainError('INVALID_PAYLOAD', 'Request body must be a JSON object.');
  }
  if (typeof body.junction_id !== 'string' || !body.junction_id.trim()) {
    throw new DomainError('MISSING_FIELD', 'Field "junction_id" is required.');
  }
  if (typeof body.command_id !== 'string' || !body.command_id.trim()) {
    throw new DomainError('MISSING_FIELD', 'Field "command_id" is required.');
  }
  if (!['ACK', 'NACK', 'OFFLINE'].includes(body.status)) {
    throw new DomainError('INVALID_CONTROLLER_STATUS', 'status must be ACK, NACK, or OFFLINE.');
  }

  let actualSignals = null;
  if (body.status === 'ACK') {
    if (!body.actual_signals || typeof body.actual_signals !== 'object') {
      throw new DomainError('MISSING_FIELD', 'actual_signals { NS, EW } is required when status is ACK.');
    }
    const { NS, EW } = body.actual_signals;
    const allowed = [SIGNAL_COLORS.RED, SIGNAL_COLORS.YELLOW, SIGNAL_COLORS.GREEN];
    if (!allowed.includes(NS) || !allowed.includes(EW)) {
      throw new DomainError('INVALID_SIGNALS', 'actual_signals NS and EW must be RED, YELLOW, or GREEN.');
    }
    if (!isSignalPairSafe({ NS, EW })) {
      throw new DomainError(
        'UNSAFE_SIGNAL_COMBINATION',
        `Unsafe actual_signals reported: NS=${NS}, EW=${EW}`,
        400
      );
    }
    actualSignals = { NS, EW };
  }

  let delayMs = 0;
  if (body.delay_ms !== undefined) {
    if (!Number.isInteger(body.delay_ms) || body.delay_ms < 0 || body.delay_ms > 30000) {
      throw new DomainError('INVALID_DELAY', 'delay_ms must be an integer between 0 and 30000.');
    }
    delayMs = body.delay_ms;
  }

  return {
    junction_id: body.junction_id.trim(),
    command_id: body.command_id.trim(),
    status: body.status,
    actual_signals: actualSignals,
    delay_ms: delayMs
  };
}

export function validateHistoryQuery(query) {
  let limit = 50;
  let offset = 0;
  if (query.limit !== undefined) {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw new DomainError('INVALID_FILTER', 'limit must be an integer between 1 and 200.');
    }
    limit = parsed;
  }
  if (query.offset !== undefined) {
    const parsed = Number(query.offset);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100000) {
      throw new DomainError('INVALID_FILTER', 'offset must be an integer >= 0.');
    }
    offset = parsed;
  }

  let direction = null;
  if (query.direction !== undefined && query.direction !== '') {
    const d = String(query.direction).trim().toUpperCase();
    if (!['NS', 'EW', 'ALL'].includes(d)) {
      throw new DomainError('INVALID_FILTER', 'direction filter must be NS, EW, or ALL.');
    }
    direction = d;
  }

  let mode = null;
  if (query.mode !== undefined && query.mode !== '') {
    const m = String(query.mode).trim().toUpperCase();
    if (!['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED'].includes(m)) {
      throw new DomainError('INVALID_FILTER', 'mode filter must be AUTOMATIC, MANUAL, EMERGENCY, or DEGRADED.');
    }
    mode = m;
  }

  const eventType =
    query.event_type !== undefined && String(query.event_type).trim() !== ''
      ? String(query.event_type).trim().toUpperCase().slice(0, 60)
      : null;

  return { eventType, direction, mode, limit, offset };
}

