"""Messages about a new online order, kept in the database until they are sent.

Checkout writes one `order_notifications` row per message in the same transaction as the order
(`plan`): Telegram to each connected chat, a push to each of the staff's phones (`target` = its
`push_tokens.id`), the «order placed» email to the customer. After the response a background
task sends them (`deliver`): a first try, then a few more after growing pauses (`RETRY_DELAYS`).
A message that went out gets `sent_at` and is never sent again. What is still unsent when the
process stops (a restart right after an order, Telegram or the mail server down for long) is
sent when the app starts again (`resend_pending`, a thread started by app.main), if the order
is under `RESEND_WITHIN` old. After `MAX_ATTEMPTS` tries in all a message is given up
(`failed_at`) and logged as an error, which reaches Sentry.

Each try locks its row (FOR UPDATE SKIP LOCKED) and checks that it is still unsent, so the
background task and the start-up pass never send the same message twice. Delivery is at least
once: a process killed between the send and its commit sends that one message again on the
next start. The text is made from the order when it is sent. A message whose order has been
cancelled meanwhile is not sent and counts as done (`sent_at`, with `last_error` saying why):
nobody needs to hear of a new order that is already cancelled.

Status news (processing, shipped...) still goes the old way, once, in the background
(routers/admin/orders.py).
"""

import logging
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.models import Order, OrderNotification, OrderStatus, TelegramRecipient
from app.services import email, push, telegram
from app.services.orders import order_load_options

log = logging.getLogger(__name__)

TELEGRAM = "telegram"
PUSH = "push"
EMAIL = "email"

# Pauses before the second, third and fourth try, in seconds, after the response.
RETRY_DELAYS: tuple[float, ...] = (5, 30, 120)
# Tries in all, over the background task and the starts after it; then the message is given up.
MAX_ATTEMPTS = 8
# A message still unsent this long after the order is given up at start instead of sent late.
RESEND_WITHIN = timedelta(days=3)
# Sent and given-up rows are removed at start after this long.
KEEP = timedelta(days=30)

# `last_error` of a message not sent because its order was cancelled first.
CANCELLED = "заказ отменён, не отправлено"

# time.sleep, replaced in the tests.
sleep = time.sleep


class Skipped(Exception):
    """Nothing to send any more: the channel was switched off or the recipient removed."""


def _now() -> datetime:
    return datetime.now(UTC)


def plan(db: Session, order: Order) -> list[OrderNotification]:
    """The messages about a new online order, added to the session before the order's commit;
    their ids go to `deliver` after it."""
    rows: list[OrderNotification] = []
    if telegram.enabled():
        rows += [
            OrderNotification(order=order, kind=TELEGRAM, target=str(r.chat_id))
            for r in telegram.recipients(db)
        ]
    # The staff's phones, not the buyer's own (the owner ordering for themselves); one row per
    # phone, so a phone Expo didn't take is tried again alone.
    if push.enabled():
        rows += [
            OrderNotification(order=order, kind=PUSH, target=str(p.id))
            for p in push.staff_phones(db, exclude_user_id=order.user_id)
        ]
    if email.enabled() and email.recipient(order):
        rows.append(OrderNotification(order=order, kind=EMAIL))
    db.add_all(rows)
    return rows


def deliver(ids: list[int]) -> None:
    """Send the messages, trying again after `RETRY_DELAYS`; run after the response."""
    pending = list(ids)
    for delay in (0, *RETRY_DELAYS):
        if delay:
            sleep(delay)
        pending = [i for i in pending if not _try_logged(i)]
        if not pending:
            return


def _try_logged(notification_id: int) -> bool:
    try:
        return _try(notification_id)
    except Exception:  # the database itself failed: the row stays unsent for the next try
        log.exception("Order notification %s: the database failed", notification_id)
        return False


def resend_pending() -> None:
    """At start: send what the previous process left unsent; forget old rows. Never raises."""
    try:
        with SessionLocal() as db:
            unsent = (OrderNotification.sent_at.is_(None), OrderNotification.failed_at.is_(None))
            late = db.execute(
                update(OrderNotification)
                .where(*unsent, OrderNotification.created_at < _now() - RESEND_WITHIN)
                .values(failed_at=_now(), last_error="не отправлено вовремя")
            ).rowcount
            if late:
                log.error("%d order notification(s) were not sent in time and are given up", late)
            old = OrderNotification.created_at < _now() - KEEP
            db.execute(delete(OrderNotification).where(old))
            db.commit()
            ids = list(
                db.scalars(
                    select(OrderNotification.id).where(*unsent).order_by(OrderNotification.id)
                )
            )
        if ids:
            log.warning("Sending %d order notification(s) left unsent before the start", len(ids))
            deliver(ids)
    except Exception:
        log.exception("Order notifications left from before the start could not be sent")


def _try(notification_id: int) -> bool:
    """One try of one message. True when nothing is left to do with it (sent, given up, gone,
    or another worker has it right now), False to try again."""
    with SessionLocal() as db:
        row = db.scalars(
            select(OrderNotification)
            .where(
                OrderNotification.id == notification_id,
                OrderNotification.sent_at.is_(None),
                OrderNotification.failed_at.is_(None),
            )
            .with_for_update(skip_locked=True)
        ).one_or_none()
        if row is None:
            return True
        row.attempts += 1
        try:
            order = db.scalars(
                select(Order).where(Order.id == row.order_id).options(*order_load_options())
            ).one()
            if order.status == OrderStatus.cancelled:
                row.sent_at, row.last_error = _now(), CANCELLED
                log.info("Order %s notification (%s) not sent: %s", order.id, row.kind, CANCELLED)
                db.commit()
                return True
            _send(db, row, order)
        except Skipped as e:
            row.failed_at, row.last_error = _now(), str(e)[:255]
            log.warning("Order %s notification (%s) skipped: %s", row.order_id, row.kind, e)
        except Exception as e:  # any failure is tried again later, never raised
            row.last_error = (str(e) or type(e).__name__)[:255]
            if row.attempts >= MAX_ATTEMPTS:
                row.failed_at = _now()
                log.error(
                    "Order %s notification (%s) not sent after %d tries: %s",
                    row.order_id,
                    row.kind,
                    row.attempts,
                    row.last_error,
                )
            else:
                log.warning(
                    "Order %s notification (%s) failed (try %d): %s",
                    row.order_id,
                    row.kind,
                    row.attempts,
                    row.last_error,
                )
                db.commit()
                return False
        else:
            row.sent_at, row.last_error = _now(), None
        db.commit()
        return True


def _for_good(error: str) -> bool:
    """A Telegram refusal no retry changes (403 Forbidden, a chat that is gone)."""
    return error.startswith("Forbidden") or "chat not found" in error


def _send(db: Session, row: OrderNotification, order: Order) -> None:
    if row.kind == TELEGRAM:
        if not telegram.enabled():
            raise Skipped("бот не подключён")
        chat_id = int(row.target)
        connected = select(TelegramRecipient.id).where(TelegramRecipient.chat_id == chat_id)
        if db.scalar(connected) is None:
            raise Skipped("получатель удалён")
        try:
            telegram.call(
                "sendMessage",
                chat_id=chat_id,
                text=telegram.order_message(order),
                disable_web_page_preview=True,
            )
        except telegram.TelegramError as e:
            # The bot was blocked or removed from the group: trying again won't help.
            if _for_good(str(e)):
                raise Skipped(str(e)) from None
            raise
    elif row.kind == PUSH:
        if not push.enabled():
            raise Skipped("уведомления выключены")
        phones = push.staff_phones(db, exclude_user_id=order.user_id)
        # A row with no phone (written before rows were per phone) goes to them all.
        tokens = [p.token for p in phones if not row.target or str(p.id) == row.target]
        if not tokens:
            raise Skipped("телефон больше не получает уведомления")
        push.deliver(tokens, *push.new_order(order), {"admin_order_id": order.id})
    elif row.kind == EMAIL:
        to = email.recipient(order)
        if not email.enabled() or not to:
            raise Skipped("почта не настроена")
        email.deliver(to, *email.order_placed(order))
    else:
        raise Skipped(f"неизвестный вид {row.kind}")
