import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS points (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, settlement TEXT NOT NULL,
      address TEXT NOT NULL, hours TEXT NOT NULL, is24x7 INTEGER NOT NULL, phone TEXT,
      services TEXT NOT NULL, note TEXT, lat REAL NOT NULL, lng REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS points_type ON points(type);
    CREATE TABLE IF NOT EXISTS addresses (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, settlement TEXT NOT NULL, queue TEXT NOT NULL,
      lat REAL NOT NULL, lng REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS help_requests (
      id TEXT PRIMARY KEY, seq INTEGER NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL, title TEXT NOT NULL,
      text TEXT NOT NULL, settlement TEXT NOT NULL, contact TEXT NOT NULL, urgent INTEGER NOT NULL,
      photo TEXT, lat REAL, lng REAL, created_at TEXT NOT NULL
    );
    -- Без зовнішнього ключа: повторний seed перезаписує демо-запити, а відгуки людей лишаються.
    CREATE TABLE IF NOT EXISTS help_responses (
      id TEXT PRIMARY KEY, seq INTEGER NOT NULL, request_id TEXT NOT NULL, message TEXT NOT NULL,
      contact TEXT NOT NULL, secret TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'sent', created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS help_responses_request ON help_responses(request_id);
    CREATE TABLE IF NOT EXISTS appeals (
      id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, number TEXT NOT NULL UNIQUE, category TEXT NOT NULL,
      description TEXT NOT NULL, address TEXT NOT NULL, contact TEXT NOT NULL,
      attachment_expected INTEGER NOT NULL, supplement TEXT, edits INTEGER NOT NULL DEFAULT 0,
      accepted_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, appeal_id TEXT NOT NULL REFERENCES appeals(id) ON DELETE CASCADE,
      name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, data BLOB NOT NULL, accepted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, status INTEGER NOT NULL,
      response TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Бази, створені раніше, отримують нові стовпці; наявні рядки не змінюються.
  addColumns(db, 'appeals', {
    code: 'TEXT',
    answers: `TEXT NOT NULL DEFAULT '[]'`,
    solved: 'INTEGER',
    rounds: 'INTEGER NOT NULL DEFAULT 0',
    reopened_at: 'TEXT',
  });
  addColumns(db, 'help_requests', {
    state: `TEXT NOT NULL DEFAULT 'open'`,
    secret: 'TEXT',
    expires_at: 'TEXT',
  });
  // Запити людей, створені до появи строку, теж мають його мати: інакше їхні контакти лежали б вічно.
  db.exec(
    `UPDATE help_requests SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+7 days')
     WHERE expires_at IS NULL AND id NOT LIKE 'help-%'`,
  );
  return db;
}

function addColumns(db: DB, table: string, cols: Record<string, string>) {
  const have = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of Object.entries(cols))
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}

export function nextSeq(db: DB, name: string): number {
  const row = db
    .prepare(
      `INSERT INTO counters(name, value) VALUES (?, 1)
       ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value`,
    )
    .get(name) as { value: number };
  return row.value;
}
