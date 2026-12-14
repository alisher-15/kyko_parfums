"""New-order messages are stored with the order and sent until they go out, once
(services/notifications.py). Nothing here reaches the network: Telegram, Expo and SMTP are
replaced by fakes."""

import smtplib
import threading

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import Order, OrderNotification, OrderStatus, PushToken, UserRole
from app.services import email, notifications, push, telegram
from tests.conftest import login, make_user
from tests.test_push import STAFF_PHONE, Sent
from tests.test_telegram import CHECKOUT, FakeTelegram, add_recipient, place_order

# The process stops before the background task runs: tests replace it with a no-op, then
# put this back.
DELIVER = notifications.deliver


class Telegram(FakeTelegram):
    """`sent()` lists the messages Telegram took, not every try."""

    def __init__(self):
        super().__init__()
        self.taken: list[tuple[int, str]] = []
        self.slow: set[int] = set()  # chats Telegram times out on

    def __call__(self, method, **params):
        if params.get("chat_id") in self.slow:
            self.calls.append((method, params))
            raise telegram.TelegramError("Telegram не отвечает")
        result = super().__call__(method, **params)
        if method == "sendMessage":
            self.taken.append((params["chat_id"], params["text"]))
        return result

    def sent(self) -> list[tuple[int, str]]:
        return self.taken


@pytest.fixture
def tg(monkeypatch):
    fake = Telegram()
    monkeypatch.setattr(get_settings(), "telegram_bot_token", "123:secret")
    monkeypatch.setattr(telegram, "call", fake)
    return fake


def rows(db) -> list[OrderNotification]:
    db.expire_all()
    return list(db.scalars(select(OrderNotification).order_by(OrderNotification.id)))


def test_a_message_that_went_out_is_never_sent_again(client, auth, catalog, db, tg):
    add_recipient(db, 111, "Айгерим")
    order = place_order(client, auth, catalog)
    (row,) = rows(db)
    assert (row.order_id, row.kind, row.target, row.attempts) == (order["id"], "telegram", "111", 1)
    assert row.sent_at is not None and row.failed_at is None

    notifications.deliver([row.id])
    notifications.resend_pending()
    assert len(tg.sent()) == 1


def test_telegram_down_keeps_the_message_for_the_next_start(client, auth, catalog, db, tg):
    add_recipient(db, 111, "Айгерим")
    tg.down = True
    order = place_order(client, auth, catalog)
    (row,) = rows(db)
    assert row.attempts == 4 and row.sent_at is None and row.failed_at is None
    assert row.last_error == "Telegram не отвечает"

    # The app restarts once Telegram is back: the order is announced, once.
    tg.down = False
    notifications.resend_pending()
    notifications.resend_pending()
    (sent,) = tg.sent()
    assert sent[0] == 111 and sent[1].startswith(f"Новый заказ №{order['id']}")
    (row,) = rows(db)
    assert row.attempts == 5 and row.sent_at is not None and row.last_error is None


def test_a_restart_right_after_the_order_loses_nothing(client, auth, catalog, db, tg, monkeypatch):
    add_recipient(db, 111, "Айгерим")
    add_recipient(db, -100500, "Kyko заказы")
    # The process stops before the background task runs.
    monkeypatch.setattr(notifications, "deliver", lambda ids: None)
    order = place_order(client, auth, catalog)
    assert tg.sent() == []
    assert [(r.target, r.attempts) for r in rows(db)] == [("111", 0), ("-100500", 0)]

    monkeypatch.setattr(notifications, "deliver", DELIVER)
    notifications.resend_pending()
    assert [chat for chat, _ in tg.sent()] == [111, -100500]
    assert all(f"№{order['id']}" in t for _, t in tg.sent())


def test_one_chat_failing_does_not_resend_to_the_others(client, auth, catalog, db, tg):
    add_recipient(db, 111, "Айгерим")
    add_recipient(db, -100500, "Kyko заказы")
    tg.slow.add(111)
    place_order(client, auth, catalog)
    assert [chat for chat, _ in tg.sent()] == [-100500]

    tg.slow.clear()
    notifications.resend_pending()
    notifications.resend_pending()
    assert [chat for chat, _ in tg.sent()] == [-100500, 111]


def test_a_chat_that_blocked_the_bot_is_not_tried_again(client, auth, catalog, db, tg):
    add_recipient(db, 111, "Айгерим")
    tg.blocked.add(111)
    place_order(client, auth, catalog)
    (row,) = rows(db)
    assert row.attempts == 1 and row.failed_at is not None
    assert row.last_error == "Forbidden: bot was blocked by the user"


def test_given_up_after_the_last_try(client, auth, catalog, db, tg, caplog):
    add_recipient(db, 111, "Айгерим")
    tg.down = True
    place_order(client, auth, catalog)
    for _ in range(3):
        notifications.resend_pending()
    (row,) = rows(db)
    assert row.attempts == notifications.MAX_ATTEMPTS
    assert row.failed_at is not None and row.sent_at is None
    assert "not sent after 8 tries" in caplog.text

    calls = len(tg.calls)
    notifications.resend_pending()
    assert len(tg.calls) == calls


def test_old_messages_are_given_up_at_start_not_sent_late(client, auth, catalog, db, tg):
    add_recipient(db, 111, "Айгерим")
    tg.down = True
    place_order(client, auth, catalog)
    with SessionLocal() as s:
        s.execute(text("UPDATE order_notifications SET created_at = now() - interval '4 days'"))
        s.commit()
    tg.down = False
    notifications.resend_pending()
    assert tg.sent() == []
    (row,) = rows(db)
    assert row.failed_at is not None and row.last_error == "не отправлено вовремя"

    with SessionLocal() as s:
        s.execute(text("UPDATE order_notifications SET created_at = now() - interval '31 days'"))
        s.commit()
    notifications.resend_pending()
    assert rows(db) == []


def test_a_removed_recipient_is_skipped(client, auth, catalog, db, tg, monkeypatch):
    recipient = add_recipient(db, 111, "Айгерим")
    monkeypatch.setattr(notifications, "deliver", lambda ids: None)
    place_order(client, auth, catalog)
    monkeypatch.setattr(notifications, "deliver", DELIVER)
    db.delete(recipient)
    db.commit()
    notifications.resend_pending()
    assert tg.sent() == []
    (row,) = rows(db)
    assert row.failed_at is not None and row.last_error == "получатель удалён"


def test_a_message_another_worker_has_is_left_to_it(client, auth, catalog, db, tg, monkeypatch):
    add_recipient(db, 111, "Айгерим")
    monkeypatch.setattr(notifications, "deliver", lambda ids: None)
    place_order(client, auth, catalog)
    monkeypatch.setattr(notifications, "deliver", DELIVER)
    (row,) = rows(db)
    with SessionLocal() as other:
        other.execute(
            text("SELECT id FROM order_notifications WHERE id = :id FOR UPDATE"), {"id": row.id}
        )
        notifications.deliver([row.id])
        assert tg.sent() == []
    notifications.deliver([row.id])
    assert len(tg.sent()) == 1


def test_the_email_is_tried_again(client, auth, catalog, db, monkeypatch):
    monkeypatch.setattr(get_settings(), "smtp_host", "smtp.example.com")
    outbox, failures = [], [OSError("connection refused")]

    def deliver(to, subject, body):
        if failures:
            raise failures.pop()
        outbox.append((to, subject))

    monkeypatch.setattr(email, "deliver", deliver)
    items = [{"variant_id": catalog["coco50"].id, "quantity": 1}]
    checkout = {**CHECKOUT, "contact_email": "anna@example.com", "items": items}
    order = client.post("/api/orders", json=checkout, headers=auth(UserRole.retail)).json()
    assert outbox == [("anna@example.com", f"Заказ №{order['id']} принят — Kyko")]
    (row,) = rows(db)
    assert (row.kind, row.attempts) == ("email", 2) and row.sent_at is not None

    # An SMTP refusal is tried again too.
    failures.append(smtplib.SMTPServerDisconnected("closed"))
    client.post("/api/orders", json=checkout, headers=auth(UserRole.retail))
    assert len(outbox) == 2


def test_the_staffs_phones_are_tried_again(client, db, catalog, monkeypatch):
    fake, down = Sent(), [True]

    def call(messages):
        if down:
            down.pop()
            raise push.PushError("сервис уведомлений Expo не отвечает")
        return fake(messages)

    monkeypatch.setattr(push, "enabled", lambda: True)
    monkeypatch.setattr(push, "call", call)
    make_user(db, "owner@example.com", UserRole.admin)
    owner = login(client, "owner@example.com")
    client.post("/api/me/push-tokens", json={"token": STAFF_PHONE}, headers=owner)

    item = {"variant_id": catalog["coco50"].id, "quantity": 1}
    order = client.post("/api/orders", json={**CHECKOUT, "items": [item]}).json()
    (messages,) = fake
    assert messages[0]["data"] == {"admin_order_id": order["id"]}
    (row,) = rows(db)
    assert (row.kind, row.attempts) == ("push", 2) and row.sent_at is not None


CASHIER_PHONE = "ExponentPushToken[cccccccccccccccccccccc]"


def test_only_the_phones_expo_did_not_take_are_tried_again(client, db, catalog, monkeypatch):
    fake, refused = Sent(), [STAFF_PHONE]

    def call(messages):
        # Expo's push service fails on the owner's phone's request, once.
        if any(m["to"] in refused for m in messages):
            refused.clear()
            raise push.PushError("сервис уведомлений Expo не отвечает")
        return fake(messages)

    monkeypatch.setattr(push, "enabled", lambda: True)
    monkeypatch.setattr(push, "call", call)
    make_user(db, "owner@example.com", UserRole.admin)
    make_user(db, "cashier@example.com", UserRole.cashier)
    for who, token in (("owner@example.com", STAFF_PHONE), ("cashier@example.com", CASHIER_PHONE)):
        client.post("/api/me/push-tokens", json={"token": token}, headers=login(client, who))
    phones = {t.token: t.id for t in db.scalars(select(PushToken))}

    item = {"variant_id": catalog["coco50"].id, "quantity": 1}
    order = client.post("/api/orders", json={**CHECKOUT, "items": [item]}).json()
    # Each phone got the news exactly once: the cashier's on the first try, the owner's on the
    # second; the try again did not reach the cashier's phone a second time.
    assert sorted(m["to"] for messages in fake for m in messages) == sorted(
        [STAFF_PHONE, CASHIER_PHONE]
    )
    assert all(m["data"] == {"admin_order_id": order["id"]} for messages in fake for m in messages)
    by_target = {r.target: r for r in rows(db)}
    assert set(by_target) == {str(phones[STAFF_PHONE]), str(phones[CASHIER_PHONE])}
    assert by_target[str(phones[STAFF_PHONE])].attempts == 2
    assert by_target[str(phones[CASHIER_PHONE])].attempts == 1
    assert all(r.sent_at is not None and r.kind == "push" for r in by_target.values())

    # Nothing is left for the next start.
    notifications.resend_pending()
    assert sum(len(messages) for messages in fake) == 2


def test_a_phone_signed_out_before_the_send_is_skipped(client, db, catalog, monkeypatch):
    fake = Sent()
    monkeypatch.setattr(push, "enabled", lambda: True)
    monkeypatch.setattr(push, "call", fake)
    make_user(db, "owner@example.com", UserRole.admin)
    owner = login(client, "owner@example.com")
    client.post("/api/me/push-tokens", json={"token": STAFF_PHONE}, headers=owner)
    monkeypatch.setattr(notifications, "deliver", lambda ids: None)
    item = {"variant_id": catalog["coco50"].id, "quantity": 1}
    client.post("/api/orders", json={**CHECKOUT, "items": [item]})
    client.post("/api/auth/push-tokens/forget", json={"token": STAFF_PHONE})

    monkeypatch.setattr(notifications, "deliver", DELIVER)
    notifications.resend_pending()
    assert fake == []
    (row,) = rows(db)
    assert row.failed_at is not None and row.last_error == "телефон больше не получает уведомления"


def test_a_cancelled_order_is_not_announced(client, auth, catalog, db, tg, monkeypatch, caplog):
    add_recipient(db, 111, "Айгерим")
    monkeypatch.setattr(notifications, "deliver", lambda ids: None)
    order = place_order(client, auth, catalog)
    # Cancelled before the message went out (the app restarted, Telegram was down...).
    db.get(Order, order["id"]).status = OrderStatus.cancelled
    db.commit()

    monkeypatch.setattr(notifications, "deliver", DELIVER)
    notifications.resend_pending()
    sends = [p for m, p in tg.calls if m == "sendMessage"]
    assert tg.sent() == [] and sends == []
    (row,) = rows(db)
    # Done, not given up: no error reaches Sentry, and it is never tried again.
    assert row.sent_at is not None and row.failed_at is None
    assert row.last_error == notifications.CANCELLED
    assert "not sent after" not in caplog.text
    notifications.resend_pending()
    assert [p for m, p in tg.calls if m == "sendMessage"] == []


def test_nothing_is_stored_when_nothing_is_set_up(client, auth, catalog, db):
    place_order(client, auth, catalog)
    assert rows(db) == []


def test_the_app_sends_what_is_left_when_it_starts(monkeypatch):
    started = threading.Event()
    monkeypatch.setattr(get_settings(), "resend_notifications_on_start", True)
    monkeypatch.setattr(notifications, "resend_pending", started.set)
    with TestClient(app):
        assert started.wait(5)


def test_resend_never_raises(monkeypatch, caplog):
    def broken():
        raise RuntimeError("database is down")

    monkeypatch.setattr(notifications, "SessionLocal", broken)
    notifications.resend_pending()
    assert "could not be sent" in caplog.text
