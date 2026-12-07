import { CONTROLLER_MODES } from '../domain/constants.js';

/**
 * Simulated PLC/field controller adapter.
 * Never mutates domain state directly: delivers correlated ACK/OFFLINE callbacks
 * asynchronously back into the serialized JunctionService queue.
 */
export class SimulatedController {
  constructor() {
    this.pendingTimers = new Set();
    this.closed = false;
  }

  /**
   * Dispatches a command after SQLite commit.
   * - AUTO_ACK: schedules correlated ACK after configured delay
   * - OFFLINE: schedules OFFLINE fault notification
   * - MANUAL: waits for explicit POST /api/controller/ack (or timeout)
   */
  dispatch(command, junctionState, onResponse) {
    if (this.closed) return;

    const mode = junctionState.controller_response_mode || CONTROLLER_MODES.AUTO_ACK;
    if (mode === CONTROLLER_MODES.MANUAL) {
      return;
    }

    const delayMs =
      mode === CONTROLLER_MODES.OFFLINE
        ? 10
        : Math.max(5, Number(junctionState.controller_delay_ms ?? 20));

    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      if (this.closed) return;

      if (mode === CONTROLLER_MODES.OFFLINE) {
        onResponse({
          junction_id: junctionState.id,
          command_id: command.command_id,
          status: 'OFFLINE'
        });
        return;
      }

      onResponse({
        junction_id: junctionState.id,
        command_id: command.command_id,
        status: 'ACK',
        actual_signals: { ...command.target_signals }
      });
    }, delayMs);

    this.pendingTimers.add(timer);
  }

  close() {
    this.closed = true;
    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
  }
}

