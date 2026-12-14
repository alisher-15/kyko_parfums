from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import RevokedSession, User, UserRole
from app.security import decode_token

bearer = HTTPBearer(auto_error=False)


def get_current_user_optional(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
) -> User | None:
    """Resolve the user from a Bearer access token; None for guests.

    An invalid/expired token is an error (401) rather than silently treating the caller as a
    guest, so the frontend knows it must refresh the token.
    """
    if creds is None:
        return None
    payload = decode_token(creds.credentials, "access")
    if payload is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Недействительный или истёкший токен")
    user = db.get(User, int(payload["sub"]))
    if user is None or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Пользователь не найден или заблокирован")
    # A password change or reset ends every session at once, not when the access token expires
    # (a stolen one was good for up to 30 more minutes). Tokens issued before ``ver`` existed
    # carry none and simply expire.
    if "ver" in payload and payload["ver"] != user.token_version:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Сессия завершена, войдите заново")
    # «Выйти» ended this session (POST /auth/logout): its access tokens too, not in 30 minutes.
    sid = payload.get("sid")
    if isinstance(sid, str) and db.get(RevokedSession, sid) is not None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Сессия завершена, войдите заново")
    return user


def get_current_user(user: User | None = Depends(get_current_user_optional)) -> User:
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Требуется авторизация")
    return user


def require_admin(user: User = Depends(get_current_user)) -> User:
    if user.role != UserRole.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Доступ только для администратора")
    return user
