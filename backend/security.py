import ipaddress
import socket
from typing import Optional
from urllib.parse import urlparse
from fastapi import Header, HTTPException
from config import allow_private_targets, get_admin_token, get_app_mode

def require_admin_token(x_admin_token: Optional[str] = Header(default = None)) -> None:
    if get_app_mode() != "internal":
        return
    excepted = get_admin_token()
    