"""Signing in by Face ID or a fingerprint: the phone's secret, revoked with the password."""

from sqlalchemy import select

from app.models import DeviceLogin, UserRole
from app.routers.auth import MAX_DEVICE_LOGINS
from tests.conftest import PASSWORD, login, make_user


def _turn_on(client, headers, name="iPhone 15"):
    r = client.post("/api/me/device-logins", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["secret"]


def _device_login(client, secret):
    return client.post("/api/auth/device-login", json={"secret": secret})


def test_the_phone_signs_in_with_its_secret(client, db):
    make_user(db, "face@example.com")
    secret = _turn_on(client, login(client, "face@example.com"))
    assert len(secret) >= 40

    r = _device_login(client, secret)
    assert r.status_code == 200, r.text
    pair = r.json()
    assert pair["user"]["email"] == "face@example.com"
    me = client.get("/api/me", headers={"Authorization": f"Bearer {pair['access_token']}"})
    assert me.status_code == 200
    # The shop keeps the hash only, and remembers when the phone came in.
    row = db.scalar(select(DeviceLogin))
    db.refresh(row)
    assert row.secret_hash != secret and row.name == "iPhone 15" and row.last_used_at

    # A wrong secret signs nobody in.
    assert _device_login(client, secret[:-2] + "xx").status_code == 401
    # Without a session nobody can make one.
    assert client.post("/api/me/device-logins", json={}).status_code == 401


def test_a_new_password_ends_it(client, db):
    make_user(db, "face2@example.com")
    headers = login(client, "face2@example.com")
    secret = _turn_on(client, headers)
    r = client.post(
        "/api/me/change-password",
        json={"current_password": PASSWORD, "new_password": "another-pass-1"},
        headers=headers,
    )
    assert r.status_code == 200, r.text
    r = _device_login(client, secret)
    assert r.status_code == 401
    assert "войдите по паролю" in r.json()["detail"]
    # Gone for good: the row is deleted, not waiting for a lucky token_version.
    assert db.scalar(select(DeviceLogin)) is None


def test_a_blocked_account_cannot_come_in(client, db):
    user = make_user(db, "face3@example.com")
    secret = _turn_on(client, login(client, "face3@example.com"))
    user.is_active = False
    db.commit()
    assert _device_login(client, secret).status_code == 401


def test_turning_it_off_and_the_limit(client, db):
    make_user(db, "face4@example.com")
    headers = login(client, "face4@example.com")
    secret = _turn_on(client, headers)
    # Turned off on the phone, even with no session left.
    assert client.post("/api/auth/device-logins/forget", json={"secret": secret}).status_code == 204
    assert _device_login(client, secret).status_code == 401

    secrets = [_turn_on(client, headers, f"phone {i}") for i in range(MAX_DEVICE_LOGINS + 2)]
    assert len(db.scalars(select(DeviceLogin)).all()) == MAX_DEVICE_LOGINS
    # The oldest phones stop working, the newest still sign in.
    assert _device_login(client, secrets[0]).status_code == 401
    assert _device_login(client, secrets[-1]).status_code == 200


def test_staff_can_use_it_and_deletion_drops_it(client, db):
    make_user(db, "boss@example.com", UserRole.admin)
    staff_secret = _turn_on(client, login(client, "boss@example.com"))
    assert _device_login(client, staff_secret).json()["user"]["role"] == "admin"

    make_user(db, "gone@example.com")
    headers = login(client, "gone@example.com")
    secret = _turn_on(client, headers)
    r = client.post("/api/me/delete", json={"password": PASSWORD}, headers=headers)
    assert r.status_code == 204
    assert _device_login(client, secret).status_code == 401
    assert len(db.scalars(select(DeviceLogin)).all()) == 1  # the boss's phone only
