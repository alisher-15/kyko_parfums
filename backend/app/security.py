import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal

import bcrypt
import jwt

from app.config import get_settings

TokenType = Literal["access", "refresh"]

# bcrypt reads at most this many bytes, and bcrypt 5 refuses a longer password. The API refuses
# one with a message (schemas/auth.py); this is the last guard for other callers (the CLI).
MAX_PASSWORD_BYTES = 72


def hash_password(password: str) -> str:
    if len(password.encode()) > MAX_PASSWORD_BYTES:
        raise ValueError(f"The password is longer than {MAX_PASSWORD_BYTES} bytes")
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), password_hash.encode())
    except ValueError:
        return False


def new_session_id() -> str:
    """One per sign-in: every token pair of the session carries it as ``sid``, through refreshes,
    so that a logout ends the whole session (``RevokedSession``)."""
    return secrets.token_hex(16)


def _create_token(user_id: int, token_type: TokenType, ttl: timedelta, **claims) -> str:
    s = get_settings()
    now = datetime.now(UTC)
    payload = {"sub": str(user_id), "type": token_type, "iat": now, "exp": now + ttl, **claims}
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_algorithm)


def create_access_token(
    user_id: int, token_version: int | None = None, session_id: str | None = None
) -> str:
    """``ver``: a password change or reset (``token_version`` + 1) ends the access tokens too.
    ``sid``: a logout of the session ends them as well."""
    ttl = timedelta(minutes=get_settings().access_token_ttl_minutes)
    claims: dict = {} if token_version is None else {"ver": token_version}
    if session_id is not None:
        claims["sid"] = session_id
    return _create_token(user_id, "access", ttl, **claims)


def create_refresh_token(user_id: int, token_version: int, session_id: str | None = None) -> str:
    ttl = timedelta(days=get_settings().refresh_token_ttl_days)
    claims: dict = {"ver": token_version}
    if session_id is not None:
        claims["sid"] = session_id
    return _create_token(user_id, "refresh", ttl, **claims)


def decode_token(token: str, expected_type: TokenType) -> dict | None:
    s = get_settings()
    try:
        payload = jwt.decode(token, s.jwt_secret, algorithms=[s.jwt_algorithm])
    except jwt.PyJWTError:
        return None
    if payload.get("type") != expected_type:
        return None
    return payload


def generate_reset_token() -> tuple[str, str]:
    """Return (raw token for the email link, sha256 hash to store in the DB)."""
    raw = secrets.token_urlsafe(32)
    return raw, hash_reset_token(raw)


def hash_reset_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()
