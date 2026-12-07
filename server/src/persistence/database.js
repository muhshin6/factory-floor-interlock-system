import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Opens a file-backed Node 24 node:sqlite DatabaseSync connection and initializes
 * repeatable schema tables without erasing existing data.
 */
export function openDatabase(dbPath) {
  const resolved = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });

  const db = new DatabaseSync(resolved);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS junctions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS active_vehicles (
      junction_id TEXT NOT NULL,
      vehicle_id TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      sequence_no INTEGER NOT NULL,
      arrived_at TEXT NOT NULL,
      PRIMARY KEY (junction_id, vehicle_id),
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vehicle_sequences (
      junction_id TEXT NOT NULL,
      vehicle_id TEXT NOT NULL,
      last_sequence_no INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (junction_id, vehicle_id),
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS processed_events (
      junction_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (junction_id, event_id),
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      junction_id TEXT NOT NULL,
      event_category TEXT NOT NULL,
      event_name TEXT NOT NULL,
      direction TEXT,
      mode TEXT NOT NULL,
      revision INTEGER NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (junction_id) REFERENCES junctions(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_junction_id
      ON audit_logs (junction_id, id DESC);
  `);

  return db;
}

/**
 * Runs a strictly synchronous unit of work inside BEGIN IMMEDIATE ... COMMIT.
 * Rolls back cleanly on any thrown error. Never use await inside fn.
 */
export function withImmediateTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection already rolled back
    }
    throw err;
  }
}

