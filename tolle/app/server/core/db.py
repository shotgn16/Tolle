"""SQLite storage. Sensitive columns end in _enc and hold Fernet ciphertext."""
import sqlite3
import threading
import time
from contextlib import contextmanager

from .config import DATA_DIR

DB_PATH = DATA_DIR / "tolle.db"
_lock = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    pw_hash TEXT NOT NULL,              -- empty: no password yet (an account made through Home Assistant)
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    must_change INTEGER NOT NULL DEFAULT 0,   -- given a temporary password: choose a new one at sign-in
    disabled INTEGER NOT NULL DEFAULT 0,      -- switched off by an admin: can't sign in
    display_name TEXT,
    source TEXT NOT NULL DEFAULT 'manual'     -- manual | setup | home-assistant
);
CREATE TABLE IF NOT EXISTS ha_links (
    ha_user_hash TEXT PRIMARY KEY,   -- hash of a Home Assistant user id (add-on only)
    user_id INTEGER NOT NULL,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    device_id TEXT,
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
    id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    name_enc TEXT,
    user_agent_enc TEXT,
    platform TEXT,
    ip_enc TEXT,
    first_seen REAL,
    last_seen REAL,
    notify INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (id, user_id)
);
CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER NOT NULL,
    key TEXT NOT NULL,
    value_enc TEXT,
    PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS studies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,              -- notes | passage | insight | plan
    title_enc TEXT,
    meta_enc TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    study_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    author TEXT NOT NULL,            -- user | ai
    type TEXT NOT NULL,              -- note | upload | analysis | research | insight | plan | transcription
    title_enc TEXT,
    content_enc TEXT,
    meta_enc TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    study_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    filename_enc TEXT,
    mime TEXT,
    size INTEGER,
    path TEXT NOT NULL,
    extracted_enc TEXT,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    device_id TEXT,
    title_enc TEXT,
    body_enc TEXT,
    action TEXT,
    created_at REAL NOT NULL,
    delivered_at REAL,
    read_at REAL
);
CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,            -- queued | running | client | done | error
    params_enc TEXT,
    messages_enc TEXT,
    result_enc TEXT,
    error TEXT,
    progress TEXT,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0   -- dismissed from the Tasks screen
);
CREATE TABLE IF NOT EXISTS source_cache (
    url TEXT PRIMARY KEY,
    fetched_at REAL NOT NULL,
    ok INTEGER NOT NULL,
    text_enc TEXT
);
CREATE INDEX IF NOT EXISTS idx_entries_study ON entries(study_id);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, delivered_at);
"""


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


_conn = None


def conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        _conn = _connect()
    return _conn


@contextmanager
def tx():
    with _lock:
        c = conn()
        try:
            yield c
            c.commit()
        except Exception:
            c.rollback()
            raise


def q(sql: str, params=()) -> list[sqlite3.Row]:
    with _lock:
        return conn().execute(sql, params).fetchall()


def q1(sql: str, params=()):
    with _lock:
        return conn().execute(sql, params).fetchone()


def ex(sql: str, params=()) -> int:
    with tx() as c:
        cur = c.execute(sql, params)
        return cur.lastrowid


def init(extra_schemas: list[str] = ()) -> None:
    """Create core tables plus any tables the enabled features bring."""
    with tx() as c:
        c.executescript(SCHEMA)
        for sql in extra_schemas:
            if sql:
                c.executescript(sql)
        # Older databases: account management columns.
        have = {r[1] for r in c.execute("PRAGMA table_info(users)")}
        for col, ddl in (("must_change", "INTEGER NOT NULL DEFAULT 0"), ("disabled", "INTEGER NOT NULL DEFAULT 0"),
                         ("display_name", "TEXT"), ("source", "TEXT NOT NULL DEFAULT 'manual'")):
            if col not in have:
                c.execute(f"ALTER TABLE users ADD COLUMN {col} {ddl}")
        # Older databases: the Tasks screen's "dismiss" column.
        if "hidden" not in {r[1] for r in c.execute("PRAGMA table_info(jobs)")}:
            c.execute("ALTER TABLE jobs ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0")
        # Jobs interrupted by a restart can never finish.
        c.execute(
            "UPDATE jobs SET status='error', error='Tolle was restarted before this finished. Please run it again.', "
            "updated_at=? WHERE status IN ('queued','running')",
            (time.time(),),
        )
