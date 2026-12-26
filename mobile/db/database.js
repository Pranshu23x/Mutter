// Mutter's on-device database (expo-sqlite). Everything the app needs to come back
// exactly as it was lives here: every dictation with its raw recording, each retry,
// and the app's settings/state. Nothing in this file talks to the network.
import * as SQLite from "expo-sqlite";

const DB_NAME = "mutter.db";
const SCHEMA_VERSION = 2;

let db = null;

// Ordered migrations: index i upgrades the schema from version i to i + 1.
const MIGRATIONS = [
  `
  CREATE TABLE IF NOT EXISTS dictations (
    id TEXT PRIMARY KEY NOT NULL,          -- the recording's file stem, e.g. 1766700000000-Work
    created_at INTEGER NOT NULL,           -- ms since epoch, when recording started
    updated_at INTEGER NOT NULL,
    persona TEXT NOT NULL DEFAULT 'Work',  -- Work | Email | Personal | Other
    output_language TEXT NOT NULL DEFAULT 'en',
    transcript TEXT,                       -- the words as heard (speech-to-text)
    text TEXT,                             -- the cleaned message Mutter typed
    status TEXT NOT NULL,                  -- done | failed | retrying
    error TEXT,
    audio_uri TEXT,                        -- file:// URI of the raw WAV kept on the phone
    duration_ms INTEGER,
    word_count INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'bubble', -- bubble | cloud
    starred INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_dictations_created ON dictations (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_dictations_status ON dictations (status);

  CREATE TABLE IF NOT EXISTS attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dictation_id TEXT NOT NULL REFERENCES dictations (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    persona TEXT,
    output_language TEXT,
    transcript TEXT,
    text TEXT,
    error TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_attempts_dictation ON attempts (dictation_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  `,
  // v2: dictations that also live on the account (older ones were only kept there).
  `
  ALTER TABLE dictations ADD COLUMN remote_id TEXT;              -- the account's copy (translations.id)
  ALTER TABLE dictations ADD COLUMN remote_audio INTEGER NOT NULL DEFAULT 0; -- 1 = the account has its recording
  CREATE UNIQUE INDEX IF NOT EXISTS idx_dictations_remote ON dictations (remote_id) WHERE remote_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS hidden_remote (remote_id TEXT PRIMARY KEY NOT NULL); -- deleted here, don't bring back
  `,
];

export function getDb() {
  if (db) return db;
  db = SQLite.openDatabaseSync(DB_NAME);
  db.execSync("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function migrate(database) {
  const row = database.getFirstSync("PRAGMA user_version");
  let version = row?.user_version ?? 0;
  while (version < SCHEMA_VERSION) {
    const sql = MIGRATIONS[version];
    database.withTransactionSync(() => {
      database.execSync(sql);
      database.execSync(`PRAGMA user_version = ${version + 1}`);
    });
    version += 1;
  }
}

// ---- tiny change feed so screens refresh when the database changes ----
const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyChange(topic) {
  for (const listener of listeners) {
    try {
      listener(topic);
    } catch {
      // a broken listener never stops the others
    }
  }
}
