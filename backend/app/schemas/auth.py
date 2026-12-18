from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, EmailStr, Field, field_validator

from app.models import UserRole
from app.schemas.common import ORMModel
from app.security import MAX_PASSWORD_BYTES

PASSWORD_TOO_LONG = (
    f"Пароль слишком длинный: не больше {MAX_PASSWORD_BYTES} байт — это {MAX_PASSWORD_BYTES} "
    f"латинских букв или цифр, а русских букв вдвое меньше"
)


def _fits_bcrypt(v: str | None) -> str | None:
    # bcrypt reads at most 72 bytes and bcrypt 5 refuses more (a 500 before this check). No
    # password longer than that was ever stored, so a longer one is refused wherever a password
    # is set or checked, with the same message.
    if v is not None and len(v.encode()) > MAX_PASSWORD_BYTES:
        raise ValueError(PASSWORD_TOO_LONG)
    return v


# repr=False: a password never shows in a printed model (logs, error reports). No max_length:
# the byte limit is shorter, and its message says why.
NewPassword = Annotated[str, Field(min_length=8, repr=False), AfterValidator(_fits_bcrypt)]
# A password typed to sign in or confirm: any length the server could have stored.
TypedPassword = Annotated[str, Field(repr=False), AfterValidator(_fits_bcrypt)]
# A new password that may be left out (the admin's user form).
OptionalNewPassword = Annotated[
    str | None, Field(default=None, min_length=8, repr=False), AfterValidator(_fits_bcrypt)
]


def _normalize_email(v: str) -> str:
    return v.strip().lower()


class RegisterIn(BaseModel):
    email: EmailStr
    password: NewPassword
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)

    _email = field_validator("email")(_normalize_email)


class LoginIn(BaseModel):
    # Plain str: logging in must not depend on today's email-validation rules.
    email: str = Field(max_length=255)
    password: TypedPassword

    _email = field_validator("email")(_normalize_email)


class RefreshIn(BaseModel):
    refresh_token: str = Field(repr=False)


class LogoutIn(BaseModel):
    # The session to end: its refresh token (the access token may have expired already).
    refresh_token: str = Field(max_length=4096, repr=False)


class ForgotPasswordIn(BaseModel):
    email: str = Field(max_length=255)

    _email = field_validator("email")(_normalize_email)


class ResetPasswordIn(BaseModel):
    token: str = Field(repr=False)
    new_password: NewPassword


class ChangePasswordIn(BaseModel):
    current_password: TypedPassword
    new_password: NewPassword


class PushTokenIn(BaseModel):
    # An Expo push token from the app: "ExponentPushToken[…]".
    token: str = Field(min_length=10, max_length=255)
    platform: Literal["ios", "android"] | None = None


class PushTokenForgetIn(BaseModel):
    token: str = Field(max_length=255)


class DeviceLoginIn(BaseModel):
    # The phone's model («iPhone 15»), shown to nobody but kept for the customer's curiosity.
    name: str | None = Field(default=None, max_length=100)


class DeviceLoginOut(BaseModel):
    # Shown once: the phone keeps it behind Face ID / the fingerprint, the shop only its hash.
    secret: str = Field(repr=False)


class DeviceSecretIn(BaseModel):
    secret: str = Field(min_length=20, max_length=128, repr=False)


class DeleteAccountIn(BaseModel):
    # The current password: a phone left unlocked must not be enough to delete the account.
    password: TypedPassword


class UserOut(ORMModel):
    id: int
    email: str
    role: UserRole
    full_name: str | None
    phone: str | None
    company_name: str | None
    wholesale_requested: bool
    requested_role: UserRole | None
    upgrade_request_note: str | None
    created_at: datetime


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    user: UserOut


class ProfileUpdate(BaseModel):
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)
    company_name: str | None = Field(default=None, max_length=255)


class UpgradeRequestIn(BaseModel):
    """Ask for the next price level. Company and phone are required for the first (wholesale)
    request unless they are already in the profile."""

    company_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)
    note: str | None = Field(default=None, max_length=1000)
