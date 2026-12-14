"""Rate limits by client address, logout on the server and long passwords
(services/throttle.py, routers/auth.py, routers/orders.py, routers/analytics.py)."""

from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app.config import Settings
from app.main import app
from app.models import AnalyticsEvent, RevokedSession, UserRole
from app.routers import analytics as analytics_router
from app.security import create_access_token, create_refresh_token
from app.services import throttle
from tests.conftest import PASSWORD, login, make_user
from tests.test_orders import CHECKOUT


def from_ip(ip: str) -> TestClient:
    """A client at another address (``request.client`` is what the limits key on)."""
    return TestClient(app, client=(ip, 50000))


def _login(c: TestClient, email: str, password: str = PASSWORD) -> int:
    return c.post("/api/auth/login", json={"email": email, "password": password}).status_code


# ---------- The client's address behind the proxies ----------


def test_the_address_is_the_one_the_proxy_adds_not_one_the_visitor_sends(db):
    """In production uvicorn runs with --proxy-headers and trusts 127.0.0.1 (Next.js in the same
    container). Its last untrusted X-Forwarded-For entry is the address Caddy or Render's
    balancer added; whatever the visitor wrote stands to the left of it."""
    make_user(db, "owner@example.com", UserRole.admin)
    proxied = ProxyHeadersMiddleware(app, trusted_hosts="127.0.0.1")
    with TestClient(proxied, client=("127.0.0.1", 40000)) as next_js:
        for i in range(10):
            r = next_js.post(
                "/api/auth/login",
                json={"email": "owner@example.com", "password": f"guess-{i}"},
                # A guesser who sends an address of his own: Caddy adds the real one after it.
                headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.9"},
            )
            assert r.status_code == 401
        locked = next_js.post(
            "/api/auth/login",
            json={"email": "owner@example.com", "password": PASSWORD},
            headers={"X-Forwarded-For": "203.0.113.9"},
        )
        assert locked.status_code == 429
        # The owner, at his own address, is not locked out.
        owner = next_js.post(
            "/api/auth/login",
            json={"email": "owner@example.com", "password": PASSWORD},
            headers={"X-Forwarded-For": "198.51.100.7"},
        )
        assert owner.status_code == 200


def test_production_needs_no_cors_origins(monkeypatch):
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    assert Settings(_env_file=None).cors_origins == []


# ---------- Password guessing ----------


def test_a_guesser_elsewhere_does_not_lock_the_owner_out(db):
    make_user(db, "owner@example.com", UserRole.admin)
    with from_ip("203.0.113.9") as attacker, from_ip("198.51.100.7") as owner:
        for i in range(10):
            assert _login(attacker, "owner@example.com", f"guess-{i}") == 401
        r = attacker.post(
            "/api/auth/login", json={"email": "owner@example.com", "password": PASSWORD}
        )
        assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
        assert "Слишком много неудачных попыток входа" in r.json()["detail"]
        assert _login(owner, "owner@example.com") == 200


def test_one_address_guessing_many_accounts_is_stopped(db, monkeypatch):
    monkeypatch.setattr(throttle.login_failures_per_ip, "limit", 5)
    make_user(db, "mine@example.com")
    make_user(db, "victim@example.com")
    with from_ip("203.0.113.9") as attacker, from_ip("198.51.100.7") as other:
        for i in range(5):
            assert _login(attacker, f"user{i}@example.com", "guess-guess") == 401
        # Signing in to an account of one's own doesn't clear the address's count.
        assert _login(attacker, "mine@example.com") == 429
        assert _login(attacker, "victim@example.com", "guess-guess") == 429
        assert _login(other, "victim@example.com") == 200


def test_a_guesser_with_many_addresses_gets_one_guess_each_past_the_email_limit(db, monkeypatch):
    monkeypatch.setattr(throttle.login_failures_per_email, "limit", 6)
    make_user(db, "owner@example.com", UserRole.admin)
    # Three addresses, two wrong passwords each: the email's limit is reached, no pair's is.
    for n in range(3):
        with from_ip(f"203.0.113.{n}") as attacker:
            for i in range(2):
                assert _login(attacker, "owner@example.com", f"guess-{n}-{i}") == 401
    # An address that has failed for this email now waits, even with the right password.
    with from_ip("203.0.113.0") as attacker:
        r = attacker.post(
            "/api/auth/login", json={"email": "owner@example.com", "password": PASSWORD}
        )
        assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
    # A fresh address gets one guess, then waits too.
    with from_ip("203.0.113.50") as fresh:
        assert _login(fresh, "owner@example.com", "guess-fresh") == 401
        assert _login(fresh, "owner@example.com", "guess-fresh-2") == 429
    # Other emails are not touched: the lock is per email.
    make_user(db, "other@example.com")
    with from_ip("203.0.113.0") as attacker:
        assert _login(attacker, "other@example.com") == 200


def test_the_owner_with_no_failures_signs_in_past_the_email_limit(db, monkeypatch):
    monkeypatch.setattr(throttle.login_failures_per_email, "limit", 4)
    make_user(db, "owner@example.com", UserRole.admin)
    for n in range(4):
        with from_ip(f"203.0.113.{n}") as attacker:
            assert _login(attacker, "Owner@Example.com ", "guess-guess") == 401
    assert throttle.login_failures_per_email.retry_after("owner@example.com") > 0
    # The owner on his own phone has never failed for this email: he signs in, and can still
    # sign in again later (a right password leaves no failure behind).
    with from_ip("198.51.100.7") as owner:
        assert _login(owner, "owner@example.com") == 200
        assert _login(owner, "owner@example.com") == 200
        # A typo of his own counts like anyone's: past the email's limit he then waits too.
        assert _login(owner, "owner@example.com", "typo-typo") == 401
        assert _login(owner, "owner@example.com") == 429


def test_the_email_limit_defaults_to_a_hundred():
    assert Settings(_env_file=None).limit_login_failures_per_email == 100


def test_change_password_and_delete_count_with_the_login(client, db):
    make_user(db, "me@example.com")
    h = login(client, "me@example.com")
    wrong = {"current_password": "not-the-password", "new_password": "new-password-1"}
    for _ in range(5):
        assert client.post("/api/me/change-password", json=wrong, headers=h).status_code == 400
    for _ in range(5):
        r = client.post("/api/me/delete", json={"password": "not-the-password"}, headers=h)
        assert r.status_code == 400
    assert _login(client, "me@example.com") == 429


# ---------- Sign-ups ----------


def test_registrations_are_limited_per_address(monkeypatch):
    monkeypatch.setattr(throttle.registrations_per_ip, "limit", 2)
    body = {"password": "password-123", "full_name": "Анна"}
    with from_ip("203.0.113.9") as a, from_ip("198.51.100.7") as b:
        assert a.post("/api/auth/register", json={**body, "email": "a1@x.kz"}).status_code == 201
        # A taken email counts too: registering is also a way to learn who has an account.
        assert a.post("/api/auth/register", json={**body, "email": "a1@x.kz"}).status_code == 409
        r = a.post("/api/auth/register", json={**body, "email": "a2@x.kz"})
        assert r.status_code == 429 and "регистраций" in r.json()["detail"]
        assert b.post("/api/auth/register", json={**body, "email": "b1@x.kz"}).status_code == 201


# ---------- Orders ----------


def _guest(c: TestClient, catalog, phone: str) -> int:
    items = [{"variant_id": catalog["coco50"].id, "quantity": 1}]
    body = {**CHECKOUT, "contact_phone": phone, "items": items}
    return c.post("/api/orders", json=body).status_code


def test_junk_guest_orders_from_one_address_do_not_block_other_guests(catalog, monkeypatch):
    monkeypatch.setattr(throttle.guest_orders_per_ip, "limit", 2)
    with from_ip("203.0.113.9") as junk, from_ip("198.51.100.7") as real:
        assert _guest(junk, catalog, "+7 700 000 00 01") == 201
        assert _guest(junk, catalog, "+7 700 000 00 02") == 201
        # New numbers don't help from the same address.
        assert _guest(junk, catalog, "+7 700 000 00 03") == 429
        assert _guest(real, catalog, "+7 701 555 55 55") == 201


def test_more_than_thirty_guests_an_hour_may_order(catalog, db):
    catalog["coco50"].stock = 100
    db.commit()
    for i in range(35):
        with from_ip(f"203.0.113.{i + 1}") as c:
            assert _guest(c, catalog, f"+7 700 000 01 {i:02d}") == 201, i


def test_the_whole_site_cap_still_stands(catalog, monkeypatch):
    monkeypatch.setattr(throttle.guest_orders, "limit", 2)
    for i in range(2):
        with from_ip(f"203.0.113.{i + 1}") as c:
            assert _guest(c, catalog, f"+7 700 000 02 0{i}") == 201
    with from_ip("198.51.100.7") as c:
        assert _guest(c, catalog, "+7 700 000 02 09") == 429


def test_an_account_has_an_order_limit_of_its_own(client, catalog, auth, db, monkeypatch):
    catalog["coco50"].stock = 100
    db.commit()
    monkeypatch.setattr(throttle.orders_per_user, "limit", 2)
    items = [{"variant_id": catalog["coco50"].id, "quantity": 1}]
    first, second = auth(), auth()
    for _ in range(2):
        r = client.post("/api/orders", json={**CHECKOUT, "items": items}, headers=first)
        assert r.status_code == 201
    r = client.post("/api/orders", json={**CHECKOUT, "items": items}, headers=first)
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
    assert "Слишком много заказов" in r.json()["detail"]
    # The retry of a checkout that went through is the same order, not a new one.
    keyed = {**CHECKOUT, "items": items, "request_key": "k" * 32}
    other = client.post("/api/orders", json=keyed, headers=second)
    assert other.status_code == 201
    again = client.post("/api/orders", json=keyed, headers=second)
    assert again.status_code == 201 and again.json()["id"] == other.json()["id"]


# ---------- Statistics ----------


def test_statistics_are_capped_per_address(db, monkeypatch):
    monkeypatch.setattr(analytics_router.per_ip, "limit", 3)
    with from_ip("203.0.113.9") as flood, from_ip("198.51.100.7") as shopper:
        for n in range(3):
            # A new made-up device each time: the address still counts.
            r = flood.post(
                "/api/events",
                json={
                    "device": f"device-{n:010d}",
                    "platform": "web",
                    "events": [{"kind": "session_start"}] * 2,
                },
            )
            assert r.status_code == 204
        one = {"device": "device-shop01", "platform": "web", "events": [{"kind": "session_start"}]}
        r = shopper.post("/api/events", json=one)
        assert r.status_code == 204
    assert len(db.scalars(select(AnalyticsEvent)).all()) == 3 + 1


# ---------- Logout ----------


def _pair(c: TestClient, email: str) -> dict:
    r = c.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200
    return r.json()


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_logout_ends_the_session_on_the_server(client, db):
    make_user(db, "me@example.com")
    phone, laptop = _pair(client, "me@example.com"), _pair(client, "me@example.com")
    # A refresh keeps the session: a token copied before it dies at the logout as well.
    old_refresh = phone["refresh_token"]
    phone = client.post("/api/auth/refresh", json={"refresh_token": old_refresh}).json()

    r = client.post("/api/auth/logout", json={"refresh_token": phone["refresh_token"]})
    assert r.status_code == 204
    for token in (phone["refresh_token"], old_refresh):
        assert client.post("/api/auth/refresh", json={"refresh_token": token}).status_code == 401
    assert client.get("/api/me", headers=_bearer(phone["access_token"])).status_code == 401
    # The other device stays signed in.
    assert client.get("/api/me", headers=_bearer(laptop["access_token"])).status_code == 200
    refreshed = client.post("/api/auth/refresh", json={"refresh_token": laptop["refresh_token"]})
    assert refreshed.status_code == 200
    # Twice is fine.
    r = client.post("/api/auth/logout", json={"refresh_token": phone["refresh_token"]})
    assert r.status_code == 204


def test_logout_of_nothing_is_fine_and_old_tokens_keep_working(client, db):
    user = make_user(db, "me@example.com")
    for junk in ("not-a-token", create_access_token(user.id, 0, "a" * 32)):
        assert client.post("/api/auth/logout", json={"refresh_token": junk}).status_code == 204
    assert db.scalars(select(RevokedSession)).all() == []
    # Tokens issued before sessions (no sid): an app that never logs out keeps working, and a
    # refresh starts a session.
    old = create_refresh_token(user.id, user.token_version)
    assert client.post("/api/auth/logout", json={"refresh_token": old}).status_code == 204
    r = client.post("/api/auth/refresh", json={"refresh_token": old})
    assert r.status_code == 200
    new = r.json()["refresh_token"]
    assert client.post("/api/auth/logout", json={"refresh_token": new}).status_code == 204
    assert client.post("/api/auth/refresh", json={"refresh_token": new}).status_code == 401


def test_logout_forgets_sessions_that_expired(client, db):
    user = make_user(db, "me@example.com")
    db.add(
        RevokedSession(
            session_id="b" * 32, user_id=user.id, expires_at=datetime.now(UTC) - timedelta(days=1)
        )
    )
    db.commit()
    pair = _pair(client, "me@example.com")
    client.post("/api/auth/logout", json={"refresh_token": pair["refresh_token"]})
    rows = db.scalars(select(RevokedSession)).all()
    assert len(rows) == 1 and rows[0].session_id != "b" * 32
    assert rows[0].expires_at > datetime.now(UTC) + timedelta(days=29)


# ---------- Passwords longer than bcrypt reads ----------

LONG = "п" * 37  # 74 bytes in UTF-8
FITS = "p" * 72


def _too_long(r) -> bool:
    return r.status_code == 422 and "Пароль слишком длинный" in str(r.json()["detail"])


def test_a_password_over_72_bytes_is_a_clear_422_everywhere(client, db, auth):
    make_user(db, "me@example.com")
    h = login(client, "me@example.com")
    owner = auth(UserRole.admin)
    reg = {"email": "new@example.com", "full_name": "Анна"}
    assert _too_long(client.post("/api/auth/register", json={**reg, "password": LONG}))
    assert _too_long(
        client.post("/api/auth/login", json={"email": "me@example.com", "password": LONG})
    )
    assert _too_long(
        client.post("/api/auth/token", data={"username": "me@example.com", "password": LONG})
    )
    assert _too_long(
        client.post(
            "/api/me/change-password",
            json={"current_password": PASSWORD, "new_password": LONG},
            headers=h,
        )
    )
    assert _too_long(
        client.post(
            "/api/me/change-password",
            json={"current_password": LONG, "new_password": "new-password-1"},
            headers=h,
        )
    )
    assert _too_long(client.post("/api/me/delete", json={"password": LONG}, headers=h))
    assert _too_long(
        client.post("/api/auth/reset-password", json={"token": "x" * 20, "new_password": LONG})
    )
    created = {"email": "staff@example.com", "password": LONG}
    assert _too_long(client.post("/api/admin/users", json=created, headers=owner))
    me = make_user(db, "other@example.com")
    assert _too_long(
        client.patch(f"/api/admin/users/{me.id}", json={"password": LONG}, headers=owner)
    )
    # 72 bytes is still a password, and nothing above counted as a wrong one.
    r = client.post("/api/auth/register", json={**reg, "password": FITS})
    assert r.status_code == 201
    assert _login(client, "new@example.com", FITS) == 200
    assert _login(client, "me@example.com") == 200
