import crypto from 'node:crypto';
import {
  CONTROLLER_MODES,
  MODES,
  PHASE_STATES,
  TIMINGS
} from '../domain/constants.js';
import { DomainError } from '../domain/errors.js';
import { computeDirectionScore, groupVehiclesByDirection } from '../domain/scheduler.js';
import {
  applyControllerResponse,
  applyOperatorCommand,
  applyTelemetryEvent,
  applyTick,
  createInitialJunctionState,
  recoverFromRestart
} from '../domain/stateMachine.js';
import { withImmediateTransaction } from '../persistence/database.js';

function hashTelemetryPayload(event) {
  const canonical = JSON.stringify({
    event_id: event.event_id,
    junction_id: event.junction_id,
    event_type: event.event_type,
    vehicle_id: event.vehicle_id,
    vehicle_type: event.vehicle_type,
    direction: event.direction,
    sequence_no: event.sequence_no,
    timestamp: event.timestamp
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function formatJunctionView(state, activeVehicles, nowMs) {
  const grouped = groupVehiclesByDirection(activeVehicles);
  const scoring = {
    NS: computeDirectionScore(grouped.NS, nowMs),
    EW: computeDirectionScore(grouped.EW, nowMs)
  };

  return {
    id: state.id,
    name: state.name,
    desired_signals: state.desired_signals,
    actual_signals: state.actual_signals,
    mode: state.mode,
    fault_lockout: state.fault_lockout,
    fault_reason: state.fault_reason,
    phase_state: state.phase_state,
    active_direction: state.active_direction,
    target_direction: state.target_direction,
    last_green_direction: state.last_green_direction,
    queues: grouped,
    queue_counts: {
      NS: grouped.NS.length,
      EW: grouped.EW.length
    },
    scoring,
    pending_command: state.pending_command,
    manual_lease:
      state.mode === MODES.MANUAL && state.manual_direction
        ? {
            direction: state.manual_direction,
            expires_at: state.manual_expires_at
          }
        : null,
    timers: {
      yellow_confirmed_at: state.yellow_confirmed_at,
      all_red_confirmed_at: state.all_red_confirmed_at,
      green_confirmed_at: state.green_confirmed_at
    },
    controller: {
      response_mode: state.controller_response_mode,
      auto_delay_ms: state.controller_delay_ms,
      status: !state.controller_online || state.controller_response_mode === CONTROLLER_MODES.OFFLINE
        ? 'OFFLINE'
        : state.fault_lockout
          ? 'DEGRADED'
          : 'ONLINE'
    },
    revision: state.revision,
    created_at: state.created_at,
    updated_at: state.updated_at
  };
}

/**
 * Serialized per-junction coordinator bridging Express/timers, SQLite transactions,
 * pure domain transitions, and post-commit controller dispatch.
 */
export class JunctionService {
  constructor({ db, repo, controller, nowFn = () => new Date().toISOString() }) {
    this.db = db;
    this.repo = repo;
    this.controller = controller;
    this.nowFn = nowFn;
    this.queues = new Map();
    this.junctionTimers = new Map();
    this.delayedTimers = new Set();
    this.closed = false;
  }

  /**
   * Enqueues work on a per-junction promise chain so concurrent requests for the same
   * junction never race, while independent junctions run without blocking each other.
   * Errors are isolated from the chain so a rejected event never poisons future work.
   */
  enqueue(junctionId, fn) {
    const prev = this.queues.get(junctionId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => fn());
    this.queues.set(junctionId, run);
    return run;
  }

  /**
   * Initializes default junction on empty DB or performs conservative crash recovery
   * across all persisted junctions on startup.
   */
  async startup() {
    const existingCount = this.repo.countJunctions();
    if (existingCount === 0) {
      await this.createJunction({
        id: 'junction-a',
        name: 'Junction A - Main Assembly Bay'
      });
      return;
    }

    const states = this.repo.listJunctionStates();
    for (const saved of states) {
      await this.enqueue(saved.id, () => {
        const nowIso = this.nowFn();
        const result = withImmediateTransaction(this.db, () => {
          const current = this.repo.getJunctionState(saved.id);
          const vehicles = this.repo.listActiveVehicles(saved.id);
          const transition = recoverFromRestart(current, nowIso);
          this.repo.updateJunctionState(transition.nextState);
          this.repo.insertAuditEvents(transition.auditEvents);
          return { state: transition.nextState, vehicles, effects: transition.effects };
        });
        this.afterCommit(result.state, result.effects);
      });
    }
  }

  afterCommit(state, effects) {
    if (this.closed) return;
    this.scheduleNextTick(state);
    for (const effect of effects) {
      if (effect.type === 'DISPATCH_CONTROLLER_COMMAND') {
        this.controller.dispatch(effect.command, state, (response) => {
          if (this.closed) return;
          this.enqueue(response.junction_id, () =>
            this.handleControllerResponseSync(response.junction_id, response)
          ).catch(() => {});
        });
      }
    }
  }

  scheduleNextTick(state) {
    const existing = this.junctionTimers.get(state.id);
    if (existing) {
      clearTimeout(existing);
      this.junctionTimers.delete(state.id);
    }
    if (this.closed) return;

    const nowMs = Date.parse(this.nowFn());
    const candidates = [];

    if (state.pending_command?.timeout_at) {
      candidates.push(Date.parse(state.pending_command.timeout_at));
    }
    if (state.phase_state === PHASE_STATES.CLEARING_YELLOW && state.yellow_confirmed_at) {
      candidates.push(Date.parse(state.yellow_confirmed_at) + TIMINGS.YELLOW_CLEARANCE_MS);
    }
    if (
      (state.phase_state === PHASE_STATES.CLEARING_ALL_RED || state.phase_state === PHASE_STATES.FAULT_RECOVERY) &&
      state.all_red_confirmed_at
    ) {
      candidates.push(Date.parse(state.all_red_confirmed_at) + TIMINGS.ALL_RED_CLEARANCE_MS);
    }
    if (state.mode === MODES.MANUAL && state.manual_expires_at) {
      candidates.push(Date.parse(state.manual_expires_at));
    }
    if (
      state.phase_state === PHASE_STATES.ACTIVE_GREEN &&
      state.mode === MODES.AUTOMATIC &&
      state.green_confirmed_at
    ) {
      const greenAt = Date.parse(state.green_confirmed_at);
      candidates.push(greenAt + TIMINGS.MIN_GREEN_MS);
      candidates.push(greenAt + TIMINGS.MAX_GREEN_MS);
    }

    const validDeadlines = candidates.filter((t) => Number.isFinite(t));
    if (validDeadlines.length === 0) return;

    const earliest = Math.min(...validDeadlines);
    const delayMs = Math.max(5, earliest - nowMs);
    const expectedRevision = state.revision;

    const timer = setTimeout(() => {
      this.junctionTimers.delete(state.id);
      if (this.closed) return;
      this.enqueue(state.id, () => this.handleTickSync(state.id, expectedRevision)).catch(() => {});
    }, delayMs);

    this.junctionTimers.set(state.id, timer);
  }

  handleTickSync(junctionId, expectedRevision) {
    const nowIso = this.nowFn();
    const res = withImmediateTransaction(this.db, () => {
      const current = this.repo.getJunctionState(junctionId);
      if (!current) return null;
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        return { state: current, effects: [], skipped: true };
      }
      const vehicles = this.repo.listActiveVehicles(junctionId);
      const transition = applyTick(current, vehicles, nowIso);
      this.repo.updateJunctionState(transition.nextState);
      if (transition.auditEvents.length > 0) {
        this.repo.insertAuditEvents(transition.auditEvents);
      }
      return { state: transition.nextState, vehicles, effects: transition.effects };
    });

    if (res && !res.skipped) {
      this.afterCommit(res.state, res.effects);
    }
  }

  handleControllerResponseSync(junctionId, response) {
    const nowIso = this.nowFn();
    const res = withImmediateTransaction(this.db, () => {
      const current = this.repo.getJunctionState(junctionId);
      if (!current) {
        throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${junctionId}" not found.`, 404);
      }
      const vehicles = this.repo.listActiveVehicles(junctionId);
      const transition = applyControllerResponse(current, vehicles, response, nowIso);
      this.repo.updateJunctionState(transition.nextState);
      if (transition.auditEvents.length > 0) {
        this.repo.insertAuditEvents(transition.auditEvents);
      }
      return {
        applied: transition.applied,
        stale: Boolean(transition.stale),
        state: transition.nextState,
        vehicles,
        effects: transition.effects
      };
    });

    this.afterCommit(res.state, res.effects);
    return {
      applied: res.applied,
      stale: res.stale,
      junction: formatJunctionView(res.state, res.vehicles, Date.parse(nowIso))
    };
  }

  async createJunction({ id, name }) {
    return this.enqueue(id, () => {
      const nowIso = this.nowFn();
      const res = withImmediateTransaction(this.db, () => {
        const existing = this.repo.getJunctionState(id);
        if (existing) {
          throw new DomainError('JUNCTION_ALREADY_EXISTS', `Junction "${id}" already exists.`, 409);
        }
        const initial = createInitialJunctionState({ id, name, nowIso });
        this.repo.insertJunctionState(initial.nextState);
        this.repo.insertAuditEvents(initial.auditEvents);
        return { state: initial.nextState, effects: initial.effects };
      });
      this.afterCommit(res.state, res.effects);
      return formatJunctionView(res.state, [], Date.parse(nowIso));
    });
  }

  listJunctions() {
    const nowMs = Date.parse(this.nowFn());
    return this.repo.listJunctionStates().map((state) => {
      const vehicles = this.repo.listActiveVehicles(state.id);
      return formatJunctionView(state, vehicles, nowMs);
    });
  }

  getJunction(junctionId) {
    const state = this.repo.getJunctionState(junctionId);
    if (!state) {
      throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${junctionId}" not found.`, 404);
    }
    const vehicles = this.repo.listActiveVehicles(junctionId);
    return formatJunctionView(state, vehicles, Date.parse(this.nowFn()));
  }

  async processTelemetry(event) {
    return this.enqueue(event.junction_id, () => {
      const nowIso = this.nowFn();
      const payloadHash = hashTelemetryPayload(event);

      try {
        const res = withImmediateTransaction(this.db, () => {
          const current = this.repo.getJunctionState(event.junction_id);
          if (!current) {
            throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${event.junction_id}" not found.`, 404);
          }

          const existingEvent = this.repo.getProcessedEvent(event.junction_id, event.event_id);
          if (existingEvent) {
            if (existingEvent.payload_hash === payloadHash) {
              const vehicles = this.repo.listActiveVehicles(event.junction_id);
              return {
                duplicate: true,
                sequenceGap: false,
                state: current,
                vehicles,
                effects: []
              };
            }
            throw new DomainError(
              'EVENT_ID_CONFLICT',
              `event_id "${event.event_id}" was already used with a different payload.`,
              409
            );
          }

          const vehicles = this.repo.listActiveVehicles(event.junction_id);
          const seqMap = this.repo.getSequenceMap(event.junction_id);
          const transition = applyTelemetryEvent(current, vehicles, seqMap, event, nowIso);

          this.repo.updateJunctionState(transition.nextState);
          this.repo.replaceActiveVehicles(event.junction_id, transition.nextVehicles);
          this.repo.upsertSequence(
            event.junction_id,
            transition.sequenceUpdate.vehicle_id,
            transition.sequenceUpdate.last_sequence_no,
            nowIso
          );
          this.repo.insertProcessedEvent({
            junction_id: event.junction_id,
            event_id: event.event_id,
            payload_hash: payloadHash,
            outcome: 'ACCEPTED',
            created_at: nowIso
          });
          this.repo.insertAuditEvents(transition.auditEvents);

          return {
            duplicate: false,
            sequenceGap: transition.sequenceGap,
            state: transition.nextState,
            vehicles: transition.nextVehicles,
            effects: transition.effects
          };
        });

        this.afterCommit(res.state, res.effects);
        return {
          status: res.duplicate ? 'DUPLICATE_IGNORED' : 'ACCEPTED',
          duplicate: res.duplicate,
          sequence_gap: res.sequenceGap,
          junction: formatJunctionView(res.state, res.vehicles, Date.parse(nowIso))
        };
      } catch (err) {
        if (err instanceof DomainError && err.code !== 'JUNCTION_NOT_FOUND') {
          this.recordRejectedTelemetryAudit(event, err, nowIso);
        }
        throw err;
      }
    });
  }

  recordRejectedTelemetryAudit(event, err, nowIso) {
    try {
      withImmediateTransaction(this.db, () => {
        const current = this.repo.getJunctionState(event.junction_id);
        if (!current) return;
        this.repo.insertAuditEvents([
          {
            junction_id: event.junction_id,
            event_category: 'TELEMETRY',
            event_name: `TELEMETRY_REJECTED_${err.code}`,
            direction: event.direction ?? null,
            mode: current.mode,
            revision: current.revision,
            details: {
              event_id: event.event_id,
              vehicle_id: event.vehicle_id,
              sequence_no: event.sequence_no,
              reason: err.message
            },
            created_at: nowIso
          }
        ]);
      });
    } catch {
      // Best-effort rejection audit
    }
  }

  async processOperatorCommand(junctionId, payload) {
    return this.enqueue(junctionId, () => {
      const nowIso = this.nowFn();
      let res;
      try {
        res = withImmediateTransaction(this.db, () => {
          const current = this.repo.getJunctionState(junctionId);
          if (!current) {
            throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${junctionId}" not found.`, 404);
          }
          const vehicles = this.repo.listActiveVehicles(junctionId);
          const transition = applyOperatorCommand(current, vehicles, payload, nowIso);
          this.repo.updateJunctionState(transition.nextState);
          if (transition.auditEvents.length > 0) {
            this.repo.insertAuditEvents(transition.auditEvents);
          }
          return { state: transition.nextState, vehicles, effects: transition.effects };
        });
      } catch (err) {
        // Persist ALL_RED verification command if CLEAR_FAULT triggered one
        if (err instanceof DomainError && err.code === 'RECOVERY_VERIFICATION_STARTED') {
          const retryRes = withImmediateTransaction(this.db, () => {
            const current = this.repo.getJunctionState(junctionId);
            const vehicles = this.repo.listActiveVehicles(junctionId);
            try {
              applyOperatorCommand(current, vehicles, payload, nowIso);
            } catch {
              // No-op; we handle explicit verification request below
            }
            return { current, vehicles };
          });
          if (retryRes.current) {
            // Re-run via dedicated helper to persist the ALL_RED verification command
            this.issueVerificationRed(junctionId, nowIso);
          }
        }
        throw err;
      }

      this.afterCommit(res.state, res.effects);
      return {
        status: 'ACCEPTED',
        junction: formatJunctionView(res.state, res.vehicles, Date.parse(nowIso))
      };
    });
  }

  issueVerificationRed(junctionId, nowIso) {
    const res = withImmediateTransaction(this.db, () => {
      const current = this.repo.getJunctionState(junctionId);
      if (!current || current.pending_command) return null;
      const next = { ...current, revision: current.revision + 1, updated_at: nowIso };
      const cmd = {
        command_id: `cmd-${junctionId}-${next.revision}`,
        target_signals: { NS: 'RED', EW: 'RED' },
        issued_at: nowIso,
        timeout_at: new Date(Date.parse(nowIso) + TIMINGS.ACK_TIMEOUT_MS).toISOString(),
        revision: next.revision,
        reason: 'RECOVERY_ALL_RED_REQUEST'
      };
      next.desired_signals = { NS: 'RED', EW: 'RED' };
      next.pending_command = cmd;
      this.repo.updateJunctionState(next);
      this.repo.insertAuditEvents([
        {
          junction_id: junctionId,
          event_category: 'CONTROLLER',
          event_name: 'COMMAND_ISSUED',
          direction: 'ALL',
          mode: next.mode,
          revision: next.revision,
          details: { command_id: cmd.command_id, target_signals: cmd.target_signals, reason: cmd.reason },
          created_at: nowIso
        }
      ]);
      return {
        state: next,
        effects: [{ type: 'DISPATCH_CONTROLLER_COMMAND', junction_id: junctionId, command: cmd }]
      };
    });
    if (res) {
      this.afterCommit(res.state, res.effects);
    }
  }

  async setControllerMode(junctionId, { response_mode, auto_delay_ms }) {
    return this.enqueue(junctionId, () => {
      const nowIso = this.nowFn();
      const res = withImmediateTransaction(this.db, () => {
        const current = this.repo.getJunctionState(junctionId);
        if (!current) {
          throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${junctionId}" not found.`, 404);
        }
        const next = {
          ...current,
          controller_response_mode: response_mode,
          controller_delay_ms: auto_delay_ms ?? current.controller_delay_ms ?? 20,
          controller_online: response_mode !== CONTROLLER_MODES.OFFLINE,
          updated_at: nowIso
        };
        this.repo.updateJunctionState(next);
        this.repo.insertAuditEvents([
          {
            junction_id: junctionId,
            event_category: 'CONTROLLER',
            event_name: 'CONTROLLER_MODE_CHANGED',
            direction: 'ALL',
            mode: next.mode,
            revision: next.revision,
            details: {
              response_mode: next.controller_response_mode,
              auto_delay_ms: next.controller_delay_ms
            },
            created_at: nowIso
          }
        ]);
        const vehicles = this.repo.listActiveVehicles(junctionId);
        return { state: next, vehicles };
      });
      if (response_mode === CONTROLLER_MODES.AUTO_ACK && res.state.pending_command) {
        this.afterCommit(res.state, [
          {
            type: 'DISPATCH_CONTROLLER_COMMAND',
            junction_id: junctionId,
            command: res.state.pending_command
          }
        ]);
      }
      return formatJunctionView(res.state, res.vehicles, Date.parse(nowIso));
    });
  }

  async submitControllerAck(payload) {
    const delayMs = Number(payload.delay_ms ?? 0);
    const exists = this.repo.getJunctionState(payload.junction_id);
    if (!exists) {
      throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${payload.junction_id}" not found.`, 404);
    }

    if (delayMs > 0) {
      const timer = setTimeout(() => {
        this.delayedTimers.delete(timer);
        if (this.closed) return;
        this.enqueue(payload.junction_id, () =>
          this.handleControllerResponseSync(payload.junction_id, payload)
        ).catch(() => {});
      }, delayMs);
      this.delayedTimers.add(timer);
      return {
        scheduled: true,
        deliver_in_ms: delayMs,
        junction_id: payload.junction_id,
        command_id: payload.command_id
      };
    }

    return this.enqueue(payload.junction_id, () =>
      this.handleControllerResponseSync(payload.junction_id, payload)
    );
  }

  getHistory(junctionId, filters) {
    const exists = this.repo.getJunctionState(junctionId);
    if (!exists) {
      throw new DomainError('JUNCTION_NOT_FOUND', `Junction "${junctionId}" not found.`, 404);
    }
    return this.repo.queryAuditHistory(junctionId, filters);
  }

  close() {
    this.closed = true;
    for (const timer of this.junctionTimers.values()) {
      clearTimeout(timer);
    }
    this.junctionTimers.clear();
    for (const timer of this.delayedTimers) {
      clearTimeout(timer);
    }
    this.delayedTimers.clear();
    this.controller.close();
  }
}

