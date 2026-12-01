from datetime import datetime
from typing import Literal

from pydantic import BaseModel, EmailStr, Field, field_validator

from app.models import UserRole
from app.schemas.common import ORMModel

# repr=False: a password never shows in a printed model (logs, error reports).
Password = Field(min_length=8, max_length=128, repr=False)


def _normalize_email(v: str) -> str:
    return v.strip().lower()


class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Password
    full_name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=64)

    _email = field_validator("email")(_normalize_email)


class LoginIn(BaseModel):
    # Plain str: logging in must not depend on today's email-validation rules.
    email: str = Field(max_length=255)
    password: str = Field(max_length=128, repr=False)

    _email = field_validator("email")(_normalize_email)


class RefreshIn(BaseModel):
    refresh_token: str = Field(repr=False)


class ForgotPasswordIn(BaseModel):
    email: str = Field(max_length=255)

    _email = field_validator("email")(_normalize_email)


class ResetPasswordIn(BaseModel):
    token: str = Field(repr=False)
    new_password: str = Password


class ChangePasswordIn(BaseModel):
    current_password: str = Field(repr=False)
    new_password: str = Password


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
    password: str = Field(max_length=128, repr=False)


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
