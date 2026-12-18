import sqlite3
import time
from contextlib import contextmanager

from .git import DATA_DIR

SCHEMA = """
CREATE TABLE IF NOT EXISTS session (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,              -- read | review
  source TEXT NOT NULL,            -- what the user typed
  repo_kind TEXT NOT NULL,         -- github | local
  repo_path TEXT NOT NULL,
  owner TEXT, name TEXT, pr INTEGER,
  base_ref TEXT, head_ref TEXT NOT NULL,
  title TEXT NOT NULL,
  fetched_at REAL,
  created_at REAL NOT NULL,
  opened_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS blob (hash TEXT PRIMARY KEY, content TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rev (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  complete INTEGER NOT NULL,       -- reviewed content == head at the time
  head_hash TEXT NOT NULL,         -- hash of head content it was made against: one revision per (file, head content)
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS rev_path ON rev(session_id, path);
CREATE TABLE IF NOT EXISTS comment (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  line INTEGER,                    -- 1-based first line in head content (or in `ref`'s); NULL = file-level note
  end_line INTEGER,                -- last line; NULL = `line`
  start_col INTEGER,               -- 1-based columns where the range starts on `line` and ends on `end_line`;
  end_col INTEGER,                 --   NULL = whole lines
  ref TEXT,                        -- commit the lines are from; NULL = head
  body TEXT NOT NULL,
  visibility TEXT NOT NULL,        -- private | github
  state TEXT NOT NULL,             -- draft | published
  head_sha TEXT,
  error TEXT,
  created_at REAL NOT NULL
);
"""


@contextmanager
def db():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DATA_DIR / "codereviewer.sqlite", timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init():
    with db() as c:
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript(SCHEMA)
        for col in ("end_line INTEGER", "start_col INTEGER", "end_col INTEGER", "ref TEXT"):  # older databases
            try:
                c.execute(f"ALTER TABLE comment ADD COLUMN {col}")
            except sqlite3.OperationalError:
                pass  # already there


def now() -> float:
    return time.time()
