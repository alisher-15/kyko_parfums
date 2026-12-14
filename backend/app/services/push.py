"""Order notifications on customers' phones (the mobile app).

The app registers an Expo push token per phone (`push_tokens`, POST /me/push-tokens). When the
shop moves an online order to processing / shipped / delivered / cancelled, the customer's
phones get a notification through Expo's push service, which hands it to Apple (APNs) or Google
(FCM). Tapping it opens the order (`data.order_id`). Sending runs as a background task after
the response, so a slow or failing push service never breaks the admin panel. A token Expo
reports as `DeviceNotRegistered` (the app was removed) is forgotten.

A new online order also goes to the staff's phones (`staff_phones`, `new_order`):
`data.admin_order_id` opens it in the app's admin panel. That one is kept in the database, one
row per phone, until Expo takes it (services/notifications.py), so a try that fails for some
phones is tried again for those phones only.

Every notification's title is the shop's name (`TITLE`), so it's clear who wrote it: iOS shows
only the app's icon next to a titled notification, not its name. The text says what happened
and the order's number in one or two short sentences.
"""

import json
import logging
import urllib.error
import urllib.request
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal
from app.models import Order, OrderChannel, OrderStatus, PushToken, User
from app.permissions import STAFF, Area, may

log = logging.getLogger(__name__)
TIMEOUT = 10
# Expo takes up to 100 messages per request.
BATCH = 100

# The title of every notification: who it is from.
TITLE = "Kyko"

# What the customer reads when the shop moves an online order on (the emails say much the same).
STATUS_NEWS = {
    OrderStatus.processing: ("принят в работу", "Мы его собираем."),
    OrderStatus.shipped: ("отправлен", "Он уже в доставке."),
    OrderStatus.delivered: ("доставлен", "Спасибо за покупку!"),
    OrderStatus.cancelled: ("отменён", "Если это ошибка, напишите нам в WhatsApp."),
}


class PushError(Exception):
    pass


def enabled() -> bool:
    return bool(get_settings().expo_push_url)


def call(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Send messages to Expo; returns one ticket per message, in the same order."""
    settings = get_settings()
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if settings.expo_access_token:
        headers["Authorization"] = f"Bearer {settings.expo_access_token}"
    request = urllib.request.Request(
        settings.expo_push_url, data=json.dumps(messages).encode(), headers=headers
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:  # noqa: S310
            body = json.load(response)
    except urllib.error.HTTPError as e:
        raise PushError(f"Expo ответил {e.code}") from None
    except (OSError, ValueError):
        raise PushError("сервис уведомлений Expo не отвечает") from None
    tickets = body.get("data")
    if not isinstance(tickets, list):
        raise PushError("Expo вернул непонятный ответ")
    return tickets


def is_token(token: str) -> bool:
    return token.startswith(("ExponentPushToken[", "ExpoPushToken[")) and token.endswith("]")


def tokens_for(db: Session, user_id: int | None) -> list[str]:
    if user_id is None:
        return []
    return list(db.scalars(select(PushToken.token).where(PushToken.user_id == user_id)))


def staff_phones(db: Session, exclude_user_id: int | None = None) -> list[PushToken]:
    """The phones of the staff who handle orders (the owner, and any cashier or warehouse
    worker), signed in to the app: a new online order is announced to them."""
    roles = [r for r in STAFF if may(r, Area.orders)]
    stmt = (
        select(PushToken)
        .join(User, User.id == PushToken.user_id)
        .where(User.role.in_(roles), User.is_active)
        .order_by(PushToken.id)
    )
    if exclude_user_id is not None:
        stmt = stmt.where(User.id != exclude_user_id)
    return list(db.scalars(stmt))


def new_order(order: Order) -> tuple[str, str]:
    """«Kyko» and «Новый заказ №214: 180 000 ₸ · Алматы · Анна, без регистрации»."""
    amount = f"{order.total_amount.quantize(Decimal(1)):,}".replace(",", " ") + " ₸"
    who = order.contact_name or ""
    if order.user_id is None:
        who = f"{who}, без регистрации" if who else "без регистрации"
    parts = [amount, order.delivery_city or "", who]
    return TITLE, f"Новый заказ №{order.id}: " + " · ".join(p for p in parts if p)


def order_status(order: Order) -> tuple[str, str] | None:
    """«Kyko» and «Заказ №214 отправлен. Он уже в доставке.» about an online order's new
    status; None when there is nothing to tell."""
    news = STATUS_NEWS.get(order.status)
    if news is None or order.channel != OrderChannel.online:
        return None
    word, more = news
    return TITLE, f"Заказ №{order.id} {word}. {more}"


def send(tokens: list[str], title: str, body: str, data: dict[str, Any]) -> None:
    """One notification to every phone; runs after the response, so it only logs failures."""
    try:
        deliver(tokens, title, body, data)
    except PushError as e:
        log.warning("Push notification failed: %s", e)


def deliver(tokens: list[str], title: str, body: str, data: dict[str, Any]) -> None:
    """One notification to every phone. Raises PushError when Expo took none or only some of
    the batches (the rest are still sent), for the callers that try again: those give it one
    phone at a time (services/notifications.py), so a try again never reaches a phone twice. A
    phone's own error is only logged: trying again would not help it."""
    dead: list[str] = []
    failure: PushError | None = None
    for start in range(0, len(tokens), BATCH):
        batch = tokens[start : start + BATCH]
        messages = [
            {
                "to": t,
                "title": title,
                "body": body,
                "data": data,
                "sound": "default",
                "channelId": "orders",
            }
            for t in batch
        ]
        try:
            tickets = call(messages)
        except PushError as e:
            failure = e
            continue
        for token, ticket in zip(batch, tickets, strict=False):
            if ticket.get("status") == "ok":
                continue
            error = (ticket.get("details") or {}).get("error")
            if error == "DeviceNotRegistered":
                dead.append(token)
            else:
                log.warning("Push to a phone failed: %s", error or ticket.get("message"))
    if dead:
        with SessionLocal() as db:
            db.execute(delete(PushToken).where(PushToken.token.in_(dead)))
            db.commit()
    if failure is not None:
        raise failure
