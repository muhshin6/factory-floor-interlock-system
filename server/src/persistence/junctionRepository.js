/**
 * Parameterized SQLite repository for junctions, active vehicle queues,
 * sequence watermarks, event deduplication, and append-only audit logs.
 */
export class JunctionRepository {
  constructor(db) {
    this.db = db;

    this.stmts = {
      countJunctions: db.prepare('SELECT COUNT(*) AS cnt FROM junctions'),
      listJunctions: db.prepare('SELECT id, name, state_json, created_at, updated_at FROM junctions ORDER BY created_at ASC'),
      getJunction: db.prepare('SELECT id, name, state_json, created_at, updated_at FROM junctions WHERE id = ?'),
      insertJunction: db.prepare(
        'INSERT INTO junctions (id, name, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
      ),
      updateJunction: db.prepare(
        'UPDATE junctions SET name = ?, state_json = ?, updated_at = ? WHERE id = ?'
      ),
      listActiveVehicles: db.prepare(
        'SELECT junction_id, vehicle_id, vehicle_type, direction, sequence_no, arrived_at FROM active_vehicles WHERE junction_id = ? ORDER BY arrived_at ASC, vehicle_id ASC'
      ),
      deleteActiveVehicles: db.prepare('DELETE FROM active_vehicles WHERE junction_id = ?'),
      insertActiveVehicle: db.prepare(
        'INSERT INTO active_vehicles (junction_id, vehicle_id, vehicle_type, direction, sequence_no, arrived_at) VALUES (?, ?, ?, ?, ?, ?)'
      ),
      listSequences: db.prepare(
        'SELECT vehicle_id, last_sequence_no FROM vehicle_sequences WHERE junction_id = ?'
      ),
      upsertSequence: db.prepare(`
        INSERT INTO vehicle_sequences (junction_id, vehicle_id, last_sequence_no, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (junction_id, vehicle_id) DO UPDATE SET
          last_sequence_no = excluded.last_sequence_no,
          updated_at = excluded.updated_at
      `),
      getProcessedEvent: db.prepare(
        'SELECT junction_id, event_id, payload_hash, outcome, created_at FROM processed_events WHERE junction_id = ? AND event_id = ?'
      ),
      insertProcessedEvent: db.prepare(
        'INSERT INTO processed_events (junction_id, event_id, payload_hash, outcome, created_at) VALUES (?, ?, ?, ?, ?)'
      ),
      insertAudit: db.prepare(
        'INSERT INTO audit_logs (junction_id, event_category, event_name, direction, mode, revision, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ),
      countAudit: db.prepare(`
        SELECT COUNT(*) AS total
        FROM audit_logs
        WHERE junction_id = ?
          AND (? IS NULL OR event_category = ? OR event_name = ?)
          AND (? IS NULL OR direction = ?)
          AND (? IS NULL OR mode = ?)
      `),
      queryAudit: db.prepare(`
        SELECT id, junction_id, event_category, event_name, direction, mode, revision, details_json, created_at
        FROM audit_logs
        WHERE junction_id = ?
          AND (? IS NULL OR event_category = ? OR event_name = ?)
          AND (? IS NULL OR direction = ?)
          AND (? IS NULL OR mode = ?)
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `)
    };
  }

  countJunctions() {
    return this.stmts.countJunctions.get().cnt;
  }

  listJunctionStates() {
    return this.stmts.listJunctions.all().map((row) => JSON.parse(row.state_json));
  }

  getJunctionState(junctionId) {
    const row = this.stmts.getJunction.get(junctionId);
    return row ? JSON.parse(row.state_json) : null;
  }

  insertJunctionState(state) {
    this.stmts.insertJunction.run(
      state.id,
      state.name,
      JSON.stringify(state),
      state.created_at,
      state.updated_at
    );
  }

  updateJunctionState(state) {
    this.stmts.updateJunction.run(
      state.name,
      JSON.stringify(state),
      state.updated_at,
      state.id
    );
  }

  listActiveVehicles(junctionId) {
    return this.stmts.listActiveVehicles.all(junctionId);
  }

  replaceActiveVehicles(junctionId, vehicles) {
    this.stmts.deleteActiveVehicles.run(junctionId);
    for (const v of vehicles) {
      this.stmts.insertActiveVehicle.run(
        junctionId,
        v.vehicle_id,
        v.vehicle_type,
        v.direction,
        v.sequence_no,
        v.arrived_at
      );
    }
  }

  getSequenceMap(junctionId) {
    const map = new Map();
    for (const row of this.stmts.listSequences.all(junctionId)) {
      map.set(row.vehicle_id, row.last_sequence_no);
    }
    return map;
  }

  upsertSequence(junctionId, vehicleId, sequenceNo, updatedAt) {
    this.stmts.upsertSequence.run(junctionId, vehicleId, sequenceNo, updatedAt);
  }

  getProcessedEvent(junctionId, eventId) {
    return this.stmts.getProcessedEvent.get(junctionId, eventId) ?? null;
  }

  insertProcessedEvent({ junction_id, event_id, payload_hash, outcome, created_at }) {
    this.stmts.insertProcessedEvent.run(junction_id, event_id, payload_hash, outcome, created_at);
  }

  insertAuditEvents(auditEvents) {
    for (const evt of auditEvents) {
      this.stmts.insertAudit.run(
        evt.junction_id,
        evt.event_category,
        evt.event_name,
        evt.direction ?? null,
        evt.mode,
        evt.revision,
        JSON.stringify(evt.details ?? {}),
        evt.created_at
      );
    }
  }

  queryAuditHistory(junctionId, { eventType = null, direction = null, mode = null, limit = 50, offset = 0 }) {
    const total = this.stmts.countAudit.get(
      junctionId,
      eventType,
      eventType,
      eventType,
      direction,
      direction,
      mode,
      mode
    ).total;

    const rows = this.stmts.queryAudit.all(
      junctionId,
      eventType,
      eventType,
      eventType,
      direction,
      direction,
      mode,
      mode,
      limit,
      offset
    );

    const items = rows.map((r) => ({
      id: r.id,
      junction_id: r.junction_id,
      event_category: r.event_category,
      event_name: r.event_name,
      direction: r.direction,
      mode: r.mode,
      revision: r.revision,
      details: JSON.parse(r.details_json),
      created_at: r.created_at
    }));

    return { total, items };
  }
}

