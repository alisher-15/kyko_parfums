from fastapi import APIRouter, Depends, Header, Response, status
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import User
from app.permissions import STAFF
from app.schemas.analytics import EventsIn
from app.security import decode_token
from app.services import analytics
from app.services.throttle import Throttle

router = APIRouter(tags=["analytics"])

# Each device sends a batch every few seconds at most; all of them together are capped too, so
# nobody can fill the database by making up device ids. What goes over is dropped quietly.
per_device = Throttle(limit=30, window=60)
everyone = Throttle(limit=1500, window=60)


def _staff(db: Session, authorization: str | None) -> bool:
    """Staff browse the shop all day: their clicks would drown the customers'. A bad or expired
    token is just a visitor here (statistics never fail a page)."""
    if not authorization or not authorization.lower().startswith("bearer "):
        return False
    payload = decode_token(authorization[7:], "access")
    user = db.get(User, int(payload["sub"])) if payload else None
    return bool(user and user.role in STAFF)


@router.post("/events", status_code=status.HTTP_204_NO_CONTENT)
def record_events(
    data: EventsIn,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """What a shopper looked at and searched for (services/analytics.py). Anonymous."""
    if (
        not per_device.retry_after(data.device)
        and not everyone.retry_after("all")
        and not _staff(db, authorization)
    ):
        per_device.hit(data.device)
        everyone.hit("all")
        analytics.record(db, data)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
