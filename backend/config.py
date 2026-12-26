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
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    return origins or ["http://localhost:3000"]

def allow_private_targets() -> bool:
    if get_app_mode() == "demo":
        return os.getenv("ALLOW_PRIVATE_TARGETS", "true").lower() == "true"
    return os.getenv("ALLOW_PRIVATE_TARGETS", "false").lower() == "true"

def get_max_retries() -> int:
    try:
        return max(1, int(os.getenv("MAX_RETRIES", "3")))
    except ValueError:
        return 3

def get_retry_base_delay() -> float:
    try:
        return max(0.05, float(os.getenv("RETRY_BASE_DELAY", "0.2")))
    except ValueError:
        return 0.2

def allow_public_demo_seed() -> bool:
    return os.getenv("ALLOW_PUBLIC_DEMO_SEED", "false").strip().lower() == "true"

def allow_public_demo_ops() -> bool:
    if os.getenv("ALLOW_PUBLIC_DEMO_OPS") is not None:
        return os.getenv("ALLOW_PUBLIC_DEMO_OPS", "false").strip().lower() == "true"
    return allow_public_demo_seed()

def get_public_seed_cooldown_sec() -> float:
    try:
        return max(5.0, float(os.getenv("PUBLIC_SEED_COOLDOWN_SEC", "30")))
    except ValueError:
        return 30.0