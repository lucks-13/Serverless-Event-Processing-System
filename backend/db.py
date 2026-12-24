import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, List

DB_PATH = Path(__file__).with_name("events.db")

def init_db() -> None:
    with sqlite3.connect(DB_PATH, timeout=10.0) as conn:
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

def save_event_row(
    event_id: str,
    event_type: str,
    status: str,
    attempts: int,
    record: Dict[str, Any],
) -> None:
    with sqlite3.connect(DB_PATH, timeout=10.0) as conn:
        conn.execute(
            """
            INSERT INTO events (event_id, event_type, status, attempts, record_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(event_id) DO UPDATE SET
                status = excluded.status,
                attempts = excluded.attempts,
                record_json = excluded.record_json
            """,
            (event_id, event_type, status, attempts, json.dumps(record)),
        )

def load_event_rows() -> List[Dict[str, Any]]:
    if not DB_PATH.exists():
        return []
    with sqlite3.connect(DB_PATH, timeout=10.0) as conn:
        rows = conn.execute("SELECT record_json FROM events").fetchall()
    return [json.loads(row[0]) for row in rows]