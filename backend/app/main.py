import logging
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import sentry_sdk
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.routers import analytics, auth, catalog, home, meta, orders
from app.routers.admin import router as admin_router
from app.services import notifications

logging.basicConfig(level=logging.INFO)

settings = get_settings()
settings.media_dir.mkdir(parents=True, exist_ok=True)
if settings.jwt_secret == "change-me-in-production":
    logging.getLogger(__name__).warning("JWT_SECRET is the default value — set it in production!")

if settings.sentry_dsn:
    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.sentry_environment,
        send_default_pii=False,  # no addresses, cookies or emails of visitors
        max_request_body_size="never",  # passwords and delivery addresses stay out of reports
        # Stack frames' variables would carry them anyway (a LoginIn with its password, a
        # CheckoutIn with a name and an address): no local variables in reports.
        include_local_variables=False,
        traces_sample_rate=0,
    )


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    # New-order messages the previous process left unsent (a restart right after an order):
    # sent in a thread, so the app answers at once.
    if settings.resend_notifications_on_start:
        threading.Thread(
            target=notifications.resend_pending, name="resend-notifications", daemon=True
        ).start()
    yield


app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

api_prefix = "/api"
app.include_router(meta.router, prefix=api_prefix)
app.include_router(auth.router, prefix=api_prefix)
app.include_router(auth.me_router, prefix=api_prefix)
app.include_router(catalog.router, prefix=api_prefix)
app.include_router(home.router, prefix=api_prefix)
app.include_router(orders.router, prefix=api_prefix)
app.include_router(analytics.router, prefix=api_prefix)
app.include_router(admin_router, prefix=api_prefix)

app.mount(settings.media_url_prefix, StaticFiles(directory=settings.media_dir), name="media")
