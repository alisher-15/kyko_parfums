from fastapi import APIRouter, Depends, Header, Request, Response, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import User
from app.permissions import STAFF
from app.schemas.analytics import EventsIn
from app.security import decode_token
from app.services import analytics
from app.services.throttle import Throttle, client_ip

router = APIRouter(tags=["analytics"])

# Counted in events, not batches (a batch holds up to 50). A shopper makes a few events a minute
# (a visit, product pages, searches). Device ids are made up by the sender, so each client
# address is capped too (generously: a mobile operator puts many shoppers behind one), and all
# of them together, so nobody can fill the database. What goes over is dropped quietly.
per_device = Throttle(limit=120, window=60)
per_ip = Throttle(limit=get_settings().limit_events_per_ip, window=60)
everyone = Throttle(limit=3000, window=60)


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
    request: Request,
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    """What a shopper looked at and searched for (services/analytics.py). Anonymous. Always 204
    once the batch's envelope is right: events over the limits, odd ones and kinds this server
    doesn't know yet are dropped quietly."""
    ip = client_ip(request)
    room = min(
        per_device.room(data.device), per_ip.room(ip), everyone.room("all"), len(data.events)
    )
    if room > 0 and not _staff(db, authorization):
        per_device.hit(data.device, room)
        per_ip.hit(ip, room)
        everyone.hit("all", room)
        analytics.record(db, data, limit=room)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
