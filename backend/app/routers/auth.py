import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.deps import get_current_user
from app.models import (
    DeviceLogin,
    PasswordResetToken,
    PushToken,
    RevokedSession,
    User,
    UserRole,
)
from app.permissions import STAFF
from app.pricing import next_role
from app.schemas.auth import (
    PASSWORD_TOO_LONG,
    ChangePasswordIn,
    DeleteAccountIn,
    DeviceLoginIn,
    DeviceLoginOut,
    DeviceSecretIn,
    ForgotPasswordIn,
    LoginIn,
    LogoutIn,
    ProfileUpdate,
    PushTokenForgetIn,
    PushTokenIn,
    RefreshIn,
    RegisterIn,
    ResetPasswordIn,
    TokenPair,
    UpgradeRequestIn,
    UserOut,
)
from app.schemas.common import Message
from app.security import (
    MAX_PASSWORD_BYTES,
    create_access_token,
    create_refresh_token,
    decode_token,
    generate_reset_token,
    hash_password,
    hash_reset_token,
    new_session_id,
    verify_password,
)
from app.services import push
from app.services.email import send_password_reset
from app.services.throttle import (
    client_ip,
    login_failures,
    login_failures_per_email,
    login_failures_per_ip,
    registrations_per_ip,
    reset_emails,
    too_many,
)

router = APIRouter(prefix="/auth", tags=["auth"])
me_router = APIRouter(prefix="/me", tags=["account"])


def issue_tokens(user: User, session_id: str | None = None) -> TokenPair:
    """A token pair of the session ``session_id``; a new session (a sign-in) without one."""
    sid = session_id or new_session_id()
    return TokenPair(
        access_token=create_access_token(user.id, user.token_version, sid),
        refresh_token=create_refresh_token(user.id, user.token_version, sid),
        user=UserOut.model_validate(user),
    )


def session_revoked(db: Session, session_id: str) -> bool:
    return db.get(RevokedSession, session_id) is not None


# ---------- Password guessing (services/throttle.py) ----------
# Wrong passwords count per (address, email), per address and per email: the owner, typing from
# his own address, is never locked out by someone guessing his password from elsewhere. The count
# per email stops a guesser with many addresses: once that email has had
# LIMIT_LOGIN_FAILURES_PER_EMAIL wrong passwords, an address that has itself typed a wrong one for
# it waits, so each address gets one guess, not ten; an address with none still signs in.


def _email_key(email: str) -> str:
    return email.strip().lower()


def _password_key(ip: str, email: str) -> str:
    return f"{ip}|{_email_key(email)}"


def _check_guessing(ip: str, email: str, message: str) -> None:
    pair = _password_key(ip, email)
    wait = max(login_failures.retry_after(pair), login_failures_per_ip.retry_after(ip))
    if not wait and login_failures.count(pair):
        wait = login_failures_per_email.retry_after(_email_key(email))
    if wait:
        raise too_many(wait, message)


def _wrong_password(ip: str, email: str) -> None:
    login_failures.hit(_password_key(ip, email))
    login_failures_per_ip.hit(ip)
    login_failures_per_email.hit(_email_key(email))


def _right_password(ip: str, email: str) -> None:
    # The address's own count stays: signing in to an account of one's own must not reset a
    # guesser's count over other accounts. Nor does the email's: the owner signing in must not
    # give a guesser with many addresses a fresh hundred.
    login_failures.reset(_password_key(ip, email))


def _authenticate(db: Session, email: str, password: str, ip: str) -> User:
    email = email.strip().lower()
    _check_guessing(ip, email, "Слишком много неудачных попыток входа.")
    user = db.scalar(select(User).where(User.email == email))
    if user is None or not verify_password(password, user.password_hash):
        _wrong_password(ip, email)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неверный email или пароль")
    if not user.is_active:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Учётная запись заблокирована")
    _right_password(ip, email)
    return user


def _check_current_password(user: User, password: str, ip: str, message: str) -> None:
    """A password typed to change the password or delete the account: guessed no faster than
    at the login, since a stolen session must not be a way to guess it."""
    _check_guessing(ip, user.email, "Слишком много неверных паролей.")
    if not verify_password(password, user.password_hash):
        _wrong_password(ip, user.email)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, message)
    _right_password(ip, user.email)


@router.post("/register", response_model=TokenPair, status_code=status.HTTP_201_CREATED)
def register(data: RegisterIn, request: Request, db: Session = Depends(get_db)):
    # Every attempt counts, an email taken too: it is also a way to learn who has an account.
    ip = client_ip(request)
    wait = registrations_per_ip.retry_after(ip)
    if wait:
        raise too_many(wait, "Слишком много регистраций с этого адреса.")
    registrations_per_ip.hit(ip)
    if db.scalar(select(User.id).where(User.email == data.email)):
        raise HTTPException(status.HTTP_409_CONFLICT, "Пользователь с таким email уже существует")
    user = User(
        email=data.email,
        password_hash=hash_password(data.password),
        full_name=data.full_name,
        phone=data.phone,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return issue_tokens(user)


@router.post("/login", response_model=TokenPair)
def login(data: LoginIn, request: Request, db: Session = Depends(get_db)):
    return issue_tokens(_authenticate(db, data.email, data.password, client_ip(request)))


@router.post("/token", response_model=TokenPair, include_in_schema=True)
def login_form(
    request: Request,
    form: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    """OAuth2 password flow (used by the Swagger UI "Authorize" button)."""
    if len(form.password.encode()) > MAX_PASSWORD_BYTES:
        raise HTTPException(422, PASSWORD_TOO_LONG)
    return issue_tokens(_authenticate(db, form.username, form.password, client_ip(request)))


@router.post("/refresh", response_model=TokenPair)
def refresh(data: RefreshIn, db: Session = Depends(get_db)):
    payload = decode_token(data.refresh_token, "refresh")
    user = db.get(User, int(payload["sub"])) if payload else None
    sid = payload.get("sid") if payload else None
    if (
        payload is None
        or user is None
        or not user.is_active
        or payload.get("ver") != user.token_version
        or (sid is not None and session_revoked(db, sid))
    ):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Сессия истекла, войдите заново")
    # The same session on: a logout ends every token it has had. A token from before sessions
    # starts one now.
    return issue_tokens(user, sid if isinstance(sid, str) else None)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(data: LogoutIn, db: Session = Depends(get_db)):
    """«Выйти»: the session of this refresh token ends on the server, its access tokens too.

    No access token needed (it may have expired). Always 204: a token that is bad, expired or
    from before sessions (no ``sid``) has nothing to end, and installed apps that never call
    this keep working as before."""
    payload = decode_token(data.refresh_token, "refresh")
    sid = payload.get("sid") if payload else None
    sub = str(payload.get("sub", "")) if payload else ""
    user = db.get(User, int(sub)) if sub.isdigit() else None
    if isinstance(sid, str) and len(sid) <= 32 and user is not None:
        now = datetime.now(UTC)
        # Any token of the session was issued by now, so none outlives this.
        until = now + timedelta(days=get_settings().refresh_token_ttl_days)
        db.execute(delete(RevokedSession).where(RevokedSession.expires_at < now))
        db.execute(
            insert(RevokedSession)
            .values(session_id=sid, user_id=user.id, expires_at=until)
            .on_conflict_do_nothing(index_elements=[RevokedSession.session_id])
        )
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/forgot-password", response_model=Message)
def forgot_password(
    data: ForgotPasswordIn, background: BackgroundTasks, db: Session = Depends(get_db)
):
    user = db.scalar(select(User).where(User.email == data.email))
    if user is not None and user.is_active and not reset_emails.retry_after(user.email):
        reset_emails.hit(user.email)
        # Only the latest link is valid.
        db.execute(
            update(PasswordResetToken)
            .where(PasswordResetToken.user_id == user.id, PasswordResetToken.used_at.is_(None))
            .values(used_at=datetime.now(UTC))
        )
        raw, token_hash = generate_reset_token()
        ttl = timedelta(minutes=get_settings().password_reset_ttl_minutes)
        db.add(
            PasswordResetToken(
                user_id=user.id, token_hash=token_hash, expires_at=datetime.now(UTC) + ttl
            )
        )
        db.commit()
        background.add_task(send_password_reset, user.email, raw)
    # Same answer whether or not the email exists (or was throttled).
    return Message(detail="Если такой email зарегистрирован, мы отправили на него ссылку")


@router.post("/reset-password", response_model=Message)
def reset_password(data: ResetPasswordIn, db: Session = Depends(get_db)):
    token = db.scalar(
        select(PasswordResetToken)
        .where(PasswordResetToken.token_hash == hash_reset_token(data.token))
        .with_for_update()
    )
    now = datetime.now(UTC)
    if token is None or token.used_at is not None or token.expires_at < now:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ссылка недействительна или устарела")
    user = db.get(User, token.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Ссылка недействительна или устарела")
    user.password_hash = hash_password(data.new_password)
    user.token_version += 1
    token.used_at = now
    db.commit()
    return Message(detail="Пароль изменён, теперь можно войти")


# ---------- Account ----------


@me_router.get("", response_model=UserOut)
def me(user: User = Depends(get_current_user)):
    return user


@me_router.patch("", response_model=UserOut)
def update_me(
    data: ProfileUpdate, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    db.commit()
    db.refresh(user)
    return user


@me_router.post("/change-password", response_model=TokenPair)
def change_password(
    data: ChangePasswordIn,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _check_current_password(
        user, data.current_password, client_ip(request), "Текущий пароль указан неверно"
    )
    user.password_hash = hash_password(data.new_password)
    user.token_version += 1  # log out other sessions
    db.commit()
    db.refresh(user)
    return issue_tokens(user)


@me_router.post("/upgrade-request", response_model=UserOut)
@me_router.post("/wholesale-request", response_model=UserOut, include_in_schema=False)
def request_upgrade(
    data: UpgradeRequestIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """Ask for the next price level (retail -> wholesale, wholesale -> bulk).

    An admin reviews the request and changes the role manually.
    """
    target = next_role(user.role)
    if target is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "У вас уже максимальный уровень цен")
    company = (data.company_name or "").strip() or user.company_name
    phone = (data.phone or "").strip() or user.phone
    if target == UserRole.wholesale and not (company and phone):
        raise HTTPException(422, "Укажите компанию и телефон для связи")
    user.company_name = company
    user.phone = phone
    user.wholesale_requested = True
    user.requested_role = target
    user.upgrade_request_note = (data.note or "").strip() or None
    db.commit()
    db.refresh(user)
    return user


@me_router.post("/delete", status_code=status.HTTP_204_NO_CONTENT)
def delete_me(
    data: DeleteAccountIn,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Delete the account from the app or the site (App Store rule 5.1.1(v)).

    Orders reference their customer and are the shop's sales records, so the row is anonymized
    instead of removed: the email, name, phone, company and upgrade request are erased, the
    password is replaced with a random one, and every session ends. Orders keep the contact
    details given at checkout. The email can be registered again as a new account.
    """
    # Staff accounts belong to the shop: the owner manages them in the admin panel.
    if user.role in STAFF:
        raise HTTPException(status.HTTP_409_CONFLICT, "Аккаунт сотрудника магазина нельзя удалить")
    _check_current_password(user, data.password, client_ip(request), "Пароль указан неверно")

    db.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == user.id))
    db.execute(delete(PushToken).where(PushToken.user_id == user.id))
    db.execute(delete(DeviceLogin).where(DeviceLogin.user_id == user.id))
    user.email = f"deleted-{user.id}@deleted.invalid"
    user.password_hash = hash_password(secrets.token_urlsafe(32))
    user.full_name = None
    user.phone = None
    user.company_name = None
    user.wholesale_requested = False
    user.requested_role = None
    user.upgrade_request_note = None
    user.is_active = False
    user.token_version += 1  # revoke refresh tokens; access tokens fail on is_active
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- Order notifications on phones (services/push.py) ----------


@me_router.post("/push-tokens", status_code=status.HTTP_204_NO_CONTENT)
def register_push_token(
    data: PushTokenIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """The app's phone, after the customer allowed notifications. A token already registered
    by someone else on this phone moves to the user signed in now."""
    if not push.is_token(data.token):
        raise HTTPException(422, "Это не адрес для уведомлений Expo")
    db.execute(
        insert(PushToken)
        .values(user_id=user.id, token=data.token, platform=data.platform)
        .on_conflict_do_update(
            index_elements=[PushToken.token],
            set_={"user_id": user.id, "platform": data.platform, "updated_at": func.now()},
        )
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/push-tokens/forget", status_code=status.HTTP_204_NO_CONTENT)
def forget_push_token(data: PushTokenForgetIn, db: Session = Depends(get_db)):
    """On logout the app stops this phone's notifications. No session needed: it may already
    have expired, and the token itself is known only to the phone."""
    db.execute(delete(PushToken).where(PushToken.token == data.token))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- Signing in by Face ID or a fingerprint in the app ----------

# A phone or two per customer is normal; more than this and the oldest stop working.
MAX_DEVICE_LOGINS = 10


def _secret_hash(secret: str) -> str:
    # The secret is 32 random bytes, so a plain sha256 is enough (nothing to guess).
    return hashlib.sha256(secret.encode()).hexdigest()


@me_router.post(
    "/device-logins", response_model=DeviceLoginOut, status_code=status.HTTP_201_CREATED
)
def create_device_login(
    data: DeviceLoginIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    """After a sign-in with the password the app turns on «Войти по Face ID» for this phone:
    the secret it gets is the phone's way in, until the password changes or it is turned off."""
    secret = secrets.token_urlsafe(32)
    db.add(
        DeviceLogin(
            user_id=user.id,
            secret_hash=_secret_hash(secret),
            name=data.name,
            token_version=user.token_version,
        )
    )
    db.flush()
    stale = db.scalars(
        select(DeviceLogin.id)
        .where(DeviceLogin.user_id == user.id)
        .order_by(DeviceLogin.created_at.desc(), DeviceLogin.id.desc())
        .offset(MAX_DEVICE_LOGINS)
    ).all()
    if stale:
        db.execute(delete(DeviceLogin).where(DeviceLogin.id.in_(stale)))
    db.commit()
    return DeviceLoginOut(secret=secret)


@router.post("/device-login", response_model=TokenPair)
def device_login(data: DeviceSecretIn, db: Session = Depends(get_db)):
    """The phone has checked Face ID or the fingerprint and hands over its secret."""
    device = db.scalar(
        select(DeviceLogin).where(DeviceLogin.secret_hash == _secret_hash(data.secret))
    )
    user = db.get(User, device.user_id) if device else None
    if (
        device is None
        or user is None
        or not user.is_active
        or (device.token_version != user.token_version)
    ):
        if device is not None:
            # The password changed or the account was blocked: this way in is gone for good.
            db.delete(device)
            db.commit()
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "Вход по Face ID отключён — войдите по паролю"
        )
    device.last_used_at = datetime.now(UTC)
    db.commit()
    return issue_tokens(user)


@router.post("/device-logins/forget", status_code=status.HTTP_204_NO_CONTENT)
def forget_device_login(data: DeviceSecretIn, db: Session = Depends(get_db)):
    """The customer turned «Вход по Face ID» off on the phone. No session needed: the secret
    itself is known only to the phone."""
    db.execute(delete(DeviceLogin).where(DeviceLogin.secret_hash == _secret_hash(data.secret)))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
