import os
from typing import List

def get_app_mode() -> str:
    mode = os.getenv("APP_MODE", "demo").strip().lower()
    return "internal" if mode == "internal" else "demo"

def get_admin_token() -> str:
    return os.getenv("ADMIN_TOKEN", "").strip()

def get_cors_origins() -> List[str]:
    raw = os.getenv("CORS_ORIGINS", "*").strip()
    if get_app_mode() == "demo" and raw == "*":
        return ["*"]
    origins = [o.strip().rstrip("/") for o in raw.]