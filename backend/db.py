import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

DEFAULT_DB_PATH = Path(__file__).with_name("events.db")
DB_PATH = Path(os.getenv("EVENTS_DB_PATH", str(DEFAULT_DB_PATH)))

def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents = True, exist_ok = True)
    return sqlite3.connect(DB_PATH, timeout = 10.0)

def init_db() -> None:
    with connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS events (
                event_id TEXT PRIMARY KEY,
                event_type TEXT NOT NULL,
                status TEXT NOT NULL,
                attempts INTEGER NOT NULL,
                record_json TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audit_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                action TEXT NOT NULL,
                actor_mode TEXT NOT NULL,
                target_id TEXT,
                detail TEXT,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at)"
        )

def save_event_row(event_id : str, event_type : str, status : str, attempts : int, record : Dict[str, Any]) -> None:
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO events (event_id, event_type, status, attempts, record_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(event_id) DO UPDATE SET
                status = excluded.status,
                attempts = excluded.attempts,
                record_json = excluded.record_json
            """,
            (event_id, event_type, status, attempts, json.dumps(record))
        )

def load_event_rows() -> List[Dict[str, Any]]:
    if not DB_PATH.exists():
        return []
    with connect() as conn:
        rows = conn.execute("SELECT record_json FROM events").fetchall()
    return [json.loads(row[0]) for row in rows]

def record_audit(action : str, actor_mode : str, target_id : Optional[str] = None, detail : Optional[str] = None) -> None:
    init_db()
    ts = datetime.now(timezone.utc).isoformat()
    with connect() as conn:
        conn.execute(
            """
            INSERT INTO audit_log (action, actor_mode, target_id, detail, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (action, actor_mode, target_id, detail, ts)
        )

def list_audit_rows(limit : int = 50) -> List[Dict[str, Any]]:
    if not DB_PATH.exists():
        return []
    with connect() as conn:
        rows = conn.execute(
            """
            SELECT id, action, actor_mode, target_id, detail, created_at
            FROM audit_log
            ORDER BY id DESC
            LIMIT ?
            """,
            (limit,)
        ).fetchall()
    return [
        {
            "id" : r[0],
            "action" : r[1],
            "actor_mode" : r[2],
            "target_id" : r[3],
            "detail" : r[4],
            "created_at" : r[5]
        }
        for r in rows
    ]

def delete_event_row(event_id : str) -> None:
    if not DB_PATH.exists():
        return
    with connect() as conn:
        conn.execute("DELETE FROM events WHERE event_id = ?", (event_id,))

def delete_events_before(cutoff_iso : str) -> int:
    if not DB_PATH.exists():
        return 0
    rows = load_event_rows()
    removed_ids = []
    for row in rows:
        status = row.get("status")
        created_at = row.get("created_at", "")
        if status in ("processed", "failed_dlq") and created_at and created_at < cutoff_iso:
            removed_ids.append(row["event_id"])
    if not removed_ids:
        return 0
    placeholders = ",".join("?" for _ in removed_ids)
    with connect() as conn:
        conn.execute(
            f"DELETE FROM events WHERE event_id IN ({placeholders})",
            tuple(removed_ids)
        )
    return len(removed_ids)