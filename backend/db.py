import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, List

DB_PATH = Path(__file__).with_name("events.db")

def init_db() -> None:
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            
        )