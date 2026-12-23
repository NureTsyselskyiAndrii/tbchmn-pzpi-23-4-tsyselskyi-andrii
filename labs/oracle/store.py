import base64
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from .model import sha256

SCHEMA = """
CREATE TABLE IF NOT EXISTS files (hash TEXT PRIMARY KEY, name TEXT NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, name TEXT NOT NULL, block INTEGER NOT NULL, position INTEGER NOT NULL, epoch INTEGER NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '') STRICT;
CREATE TABLE IF NOT EXISTS rounds (round INTEGER PRIMARY KEY, epoch INTEGER NOT NULL, event TEXT NOT NULL UNIQUE, model_hash TEXT NOT NULL, input_hash TEXT NOT NULL, nonce INTEGER NOT NULL, hashes TEXT NOT NULL, raw TEXT NOT NULL, status TEXT NOT NULL, sent_at REAL NOT NULL, gas INTEGER, details TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY, at TEXT NOT NULL, level TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def cid_of(digest: str) -> str:
    raw = bytes([1, 0x55, 0x12, 0x20]) + bytes.fromhex(digest[2:])
    return "b" + base64.b32encode(raw).decode().lower().rstrip("=")


class Store:
    def __init__(self, path: Path | str):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self.lock = threading.RLock()

    def rows(self, sql: str, *args) -> list[dict]:
        with self.lock:
            return [dict(row) for row in self.db.execute(sql, args).fetchall()]

    def one(self, sql: str, *args) -> dict | None:
        found = self.rows(sql, *args)
        return found[0] if found else None

    def run(self, sql: str, *args) -> int:
        with self.lock:
            return self.db.execute(sql, args).rowcount

    def put(self, name: str, content: bytes) -> str:
        digest = sha256(content)
        self.run("INSERT OR IGNORE INTO files VALUES (?, ?, ?, ?)", digest, name, content, now())
        return digest

    def get(self, digest: str) -> bytes | None:
        row = self.one("SELECT content FROM files WHERE hash = ?", digest)
        return row and bytes(row["content"])

    def value(self, key: str, default=None):
        row = self.one("SELECT value FROM state WHERE key = ?", key)
        return json.loads(row["value"]) if row else default

    def save(self, key: str, value) -> None:
        self.run("INSERT INTO state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, json.dumps(value, ensure_ascii=False))

    def log(self, action: str, level: str = "info", **detail) -> None:
        self.run("INSERT INTO journal (at, level, action, detail) VALUES (?, ?, ?, ?)", now(), level, action, json.dumps(detail, ensure_ascii=False))
        print(f"{now()} {level:5} {action} {json.dumps(detail, ensure_ascii=False)}", flush=True)

    def remember(self, events: list[tuple], cursor: int) -> int:
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                added = sum(self.db.execute("INSERT OR IGNORE INTO events (id, name, block, position, epoch, status) VALUES (?, ?, ?, ?, ?, 'new')", e).rowcount for e in events)
                self.save("cursor", cursor)
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
        return added

    def prepare(self, row: dict) -> None:
        with self.lock:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                self.db.execute("DELETE FROM rounds WHERE round = ? AND status = 'failed'", (row["round"],))
                self.db.execute("INSERT INTO rounds (round, epoch, event, model_hash, input_hash, nonce, hashes, raw, status, sent_at, details) VALUES (:round, :epoch, :event, :model_hash, :input_hash, :nonce, :hashes, :raw, 'prepared', :sent_at, :details)", row)
                self.db.execute("UPDATE events SET status = 'working' WHERE id = ?", (row["event"],))
                self.db.execute("COMMIT")
            except BaseException:
                self.db.execute("ROLLBACK")
                raise
