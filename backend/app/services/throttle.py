"""Rate limits: password guessing, sign-ups, orders, reset emails, statistics.

Attempts are counted in process memory: the app runs as one uvicorn process, and a restart only
forgets the counts.

Keys are emails, phone numbers, user ids and client addresses (``client_ip``). The address is the
visitor's, not the proxy's: Caddy (VPS) or Render's balancer sets ``X-Forwarded-For``, Next.js
passes it on unchanged to FastAPI on 127.0.0.1, and uvicorn's ``--proxy-headers`` (on by default,
trusting only ``FORWARDED_ALLOW_IPS``, 127.0.0.1 by default) puts its last untrusted entry into
``request.client``. A visitor's own ``X-Forwarded-For`` is replaced by Caddy, and anyway stands to
the left of the address the proxy adds, so it can't pick the key. The limits per address are
generous: a mobile operator puts many customers behind one address.

The limits are settings (``LIMIT_*``), so the browser tests, which all come from 127.0.0.1, can
raise the ones a test run goes past (e2e/scripts/start-backend.sh).
"""

import threading
import time
from collections import deque

from fastapi import HTTPException, Request, status

from app.config import get_settings

MAX_KEYS = 10_000
_ALL: list["Throttle"] = []


class Throttle:
    """At most ``limit`` attempts per key within a sliding window of ``window`` seconds."""

    def __init__(self, limit: int, window: int):
        self.limit = limit
        self.window = window
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        _ALL.append(self)

    def _prune(self, key: str, now: float) -> deque[float] | None:
        hits = self._hits.get(key)
        while hits and hits[0] <= now - self.window:
            hits.popleft()
        if hits is not None and not hits:
            del self._hits[key]
            return None
        return hits

    def retry_after(self, key: str) -> int:
        """Seconds until the key may try again; 0 when it may try now."""
        with self._lock:
            now = time.monotonic()
            hits = self._prune(key, now)
            if hits is None or len(hits) < self.limit:
                return 0
            return int(hits[0] + self.window - now) + 1

    def count(self, key: str) -> int:
        """How many hits the key has within the window."""
        with self._lock:
            hits = self._prune(key, time.monotonic())
            return len(hits) if hits else 0

    def room(self, key: str) -> int:
        """How many more hits the key may have now."""
        with self._lock:
            hits = self._prune(key, time.monotonic())
            return self.limit - (len(hits) if hits else 0)

    def hit(self, key: str, n: int = 1) -> None:
        """Count ``n`` attempts at once (a batch of statistics events counts each event)."""
        if n <= 0:
            return
        with self._lock:
            now = time.monotonic()
            if len(self._hits) >= MAX_KEYS:
                for k in list(self._hits):
                    self._prune(k, now)
                # Still full (a flood of made-up emails): forget a tenth, so memory stays bounded
                # and a login never waits on a sweep of hundreds of thousands of keys. The keys
                # hit least lately go first (the dict is kept in that order), and a locked key
                # only when nothing else is left: a flood must not unlock the email it targets.
                if len(self._hits) >= MAX_KEYS:
                    order = list(self._hits)
                    locked = {k for k in order if len(self._hits[k]) >= self.limit}
                    victims = [k for k in order if k not in locked] + [
                        k for k in order if k in locked
                    ]
                    for k in victims[: MAX_KEYS // 10]:
                        del self._hits[k]
            # Moved to the end: the dict runs from the key hit least lately to the latest.
            hits = self._hits.pop(key, None) or deque()
            hits.extend([now] * n)
            self._hits[key] = hits

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()


def clear_all() -> None:
    """Forget every count (tests)."""
    for t in _ALL:
        t.clear()


def client_ip(request: Request) -> str:
    """The visitor's address (see the module's docstring)."""
    return request.client.host if request.client else "unknown"


def too_many(wait: int, message: str) -> HTTPException:
    """A 429 that says when to come back, in minutes, and in ``Retry-After``."""
    minutes = max(1, -(-wait // 60))
    return HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS,
        f"{message} Попробуйте через {minutes} мин.",
        headers={"Retry-After": str(wait)},
    )


_s = get_settings()
HOUR = 60 * 60

# Wrong passwords per (address, email): only a guesser's own address is locked, so nobody can
# keep the owner out of his account from elsewhere. And per address over all emails, so one
# address can't guess its way through many accounts. And per email over all addresses, with a
# high limit: past it, every address that has itself typed a wrong password for that email is
# locked (a guesser with many addresses), while an address with no failures for it (the owner on
# his own phone) still signs in (routers/auth.py, ``_check_guessing``).
login_failures = Throttle(limit=_s.limit_login_failures, window=15 * 60)
login_failures_per_ip = Throttle(limit=_s.limit_login_failures_per_ip, window=15 * 60)
login_failures_per_email = Throttle(limit=_s.limit_login_failures_per_email, window=15 * 60)
# Password-reset emails per address.
reset_emails = Throttle(limit=3, window=HOUR)
# New accounts per client address.
registrations_per_ip = Throttle(limit=_s.limit_registrations_per_ip, window=HOUR)
# Orders without an account, so that nobody can empty the shelves with made-up orders: per phone
# number and per client address, and a high cap for the whole site as a last guard.
guest_orders_per_phone = Throttle(limit=_s.limit_guest_orders_per_phone, window=HOUR)
guest_orders_per_ip = Throttle(limit=_s.limit_guest_orders_per_ip, window=HOUR)
guest_orders = Throttle(limit=_s.limit_guest_orders_total, window=HOUR)
# Orders of a customer with an account (user id).
orders_per_user = Throttle(limit=_s.limit_orders_per_user, window=HOUR)
