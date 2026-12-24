import os
from typing import List

def get_app_mode() -> str:
    mode = os.getenv("APP_MODE", "demo").strip().lower()
    return 