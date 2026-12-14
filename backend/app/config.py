from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "Kyko API"
    database_url: str = "postgresql+psycopg://kyko:kyko@localhost:5432/kyko"

    # JWT
    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    access_token_ttl_minutes: int = 30
    refresh_token_ttl_days: int = 30
    password_reset_ttl_minutes: int = 60

    # Rate limits (app/services/throttle.py). Per client address they are generous: a mobile
    # operator puts many customers behind one address. The browser tests raise some of them.
    limit_login_failures: int = 10  # wrong passwords per (address, email) in 15 min
    limit_login_failures_per_ip: int = 50  # wrong passwords per address, any emails, in 15 min
    # Wrong passwords per email, any addresses, in 15 min; past it only the addresses that have
    # themselves failed for that email are locked.
    limit_login_failures_per_email: int = 100
    limit_registrations_per_ip: int = 10  # new accounts per address an hour
    limit_guest_orders_per_phone: int = 3  # orders without an account per phone number an hour
    limit_guest_orders_per_ip: int = 10  # orders without an account per address an hour
    limit_guest_orders_total: int = 300  # orders without an account, the whole site, an hour
    limit_orders_per_user: int = 20  # orders of one account an hour
    limit_events_per_ip: int = 600  # statistics events per address a minute

    # CORS. The site and the API share one origin (Next.js proxies /api) and the apps send no
    # Origin, so production needs none; local tools add theirs (an Expo web build, :8081).
    cors_origins: list[str] = []
    # Used in password-reset links. On Render the public URL is picked up automatically.
    frontend_url: str = Field(
        default="http://localhost:3000",
        validation_alias=AliasChoices("FRONTEND_URL", "RENDER_EXTERNAL_URL"),
    )

    # Page with the dollar rate (app/services/rates.py). Empty = never read it: the admin types
    # the rate by hand.
    rate_source_url: str = "https://www.mig.kz/"
    # The fragrance database a new card's photo, notes and accords are suggested from
    # (services/fragrance_source.py, Parfumo). Empty = never ask it: no suggestions (tests, e2e).
    fragrance_source_url: str = "https://www.parfumo.com"

    # Business day boundaries for "today" figures on the dashboard.
    timezone: str = "Asia/Almaty"
    # Used in human-readable order history messages.
    currency_sign: str = "₸"

    # Media (uploaded product photos / brand logos). Phone photos are often 5-10 MB; they are
    # made small when uploaded (app/services/images.py).
    media_dir: Path = BASE_DIR / "media"
    media_url_prefix: str = "/media"
    max_upload_mb: int = 15
    # Cloudflare R2 (or any S3-compatible storage) for uploads. All five set => files go to the
    # bucket and survive redeploys; otherwise to media_dir (app/services/storage.py).
    r2_endpoint: str = ""  # https://<account id>.r2.cloudflarestorage.com
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    r2_bucket: str = ""
    r2_public_url: str = ""  # https://pub-<id>.r2.dev or your own domain

    # Telegram bot for new-order messages (app/services/telegram.py), from @BotFather.
    # Empty => no messages; who gets them is set in the admin panel.
    telegram_bot_token: str = ""

    # Order notifications on the mobile app's phones go through Expo's push service
    # (app/services/push.py), which hands them to Apple and Google. Empty URL => never send
    # (tests, the e2e backend). EXPO_ACCESS_TOKEN is needed only when «Enhanced security for push
    # notifications» is on in the Expo project.
    expo_push_url: str = "https://exp.host/--/api/v2/push/send"
    expo_access_token: str = ""

    # Send the new-order messages a previous run left unsent when the app starts
    # (services/notifications.py). Off in the tests, which start the app for every test.
    resend_notifications_on_start: bool = True

    # SMTP for password recovery and order emails to customers (app/services/email.py). Empty
    # host => no emails; each one is only noted in the log.
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = "no-reply@kyko.local"
    smtp_tls: bool = True
    # Without SMTP, write the whole email to the log too: dev and the browser tests read reset
    # links from it. Never on a live site, where a logged link resets someone's password.
    email_log_body: bool = False

    # Error reports to Sentry (sentry.io). Empty => none. Browser errors come through
    # POST /api/client-errors, so one DSN covers the site and the API.
    sentry_dsn: str = ""
    sentry_environment: str = "production"

    @field_validator("database_url")
    @classmethod
    def use_psycopg_driver(cls, v: str) -> str:
        # Hosting providers hand out postgres:// or postgresql:// URLs; SQLAlchemy needs the driver.
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix) :]
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
