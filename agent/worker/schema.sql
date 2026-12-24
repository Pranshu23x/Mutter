-- One row per agent step: what was asked, what the phone showed, what the model replied.
CREATE TABLE IF NOT EXISTS steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id TEXT,
  task_id TEXT,
  instruction TEXT,
  conversation TEXT,
  history TEXT,       -- JSON: steps already taken, with outcomes
  app TEXT,
  screen TEXT,        -- element labels, one per line (truncated)
  reply TEXT,         -- the model's raw text
  actions TEXT,       -- JSON: parsed actions with risk flags
  error TEXT,
  ms INTEGER
);
CREATE INDEX IF NOT EXISTS steps_task ON steps(task_id);
CREATE INDEX IF NOT EXISTS steps_at ON steps(at);
