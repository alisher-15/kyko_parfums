"""The shop's own statistics: anonymous events in, the owner's report out."""

from sqlalchemy import select

from app.models import AnalyticsEvent, UserRole
from tests.test_orders import CHECKOUT

DEVICE = "device-0000000001"


def _send(client, events, device=DEVICE, platform="web", headers=None):
    r = client.post(
        "/api/events",
        json={"device": device, "platform": platform, "events": events},
        headers=headers or {},
    )
    assert r.status_code == 204, r.text


def test_events_are_stored_anonymously(client, db, catalog):
    coco = catalog["coco50"].product_id
    _send(
        client,
        [
            {"kind": "view", "product_id": coco},
            {"kind": "search", "query": "  Шанель   Коко ", "results": 3},
            {"kind": "cart", "product_id": coco},
            # Missing what they are about: dropped.
            {"kind": "view"},
            {"kind": "search", "query": "   "},
        ],
    )
    rows = db.scalars(select(AnalyticsEvent).order_by(AnalyticsEvent.id)).all()
    assert [r.kind.value for r in rows] == ["view", "search", "cart"]
    assert rows[1].query == "шанель коко" and rows[1].results == 3
    assert {r.device for r in rows} == {DEVICE} and {r.platform for r in rows} == {"web"}

    # A made-up platform or device id is refused.
    bad = {"device": "x", "platform": "web", "events": [{"kind": "view", "product_id": coco}]}
    assert client.post("/api/events", json=bad).status_code == 422


def test_staff_clicks_are_left_out(client, db, catalog, auth):
    coco = catalog["coco50"].product_id
    _send(client, [{"kind": "view", "product_id": coco}], headers=auth(UserRole.admin))
    assert db.scalar(select(AnalyticsEvent)) is None
    # A customer's session counts; an expired or broken token is just a visitor.
    _send(client, [{"kind": "view", "product_id": coco}], headers=auth())
    _send(client, [{"kind": "view", "product_id": coco}], headers={"Authorization": "Bearer junk"})
    assert len(db.scalars(select(AnalyticsEvent)).all()) == 2


def test_the_owners_report(client, db, catalog, auth):
    coco = catalog["coco50"].product_id
    _send(
        client, [{"kind": "view", "product_id": coco}] * 3 + [{"kind": "cart", "product_id": coco}]
    )
    _send(
        client,
        [
            {"kind": "view", "product_id": coco},
            {"kind": "search", "query": "baccarat", "results": 0},
        ],
        device="device-0000000002",
        platform="ios",
    )
    _send(
        client,
        [{"kind": "search", "query": "Baccarat", "results": 0}],
        device="device-03",
        platform="android",
    )
    _send(client, [{"kind": "search", "query": "coco", "results": 2}])
    items = [{"variant_id": catalog["coco50"].id, "quantity": 2}]
    assert client.post("/api/orders", json={**CHECKOUT, "items": items}).status_code == 201

    r = client.get("/api/admin/analytics?days=7", headers=auth(UserRole.admin))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["devices"] == 3 and body["views"] == 4 and body["carts"] == 1
    assert body["searches"] == 3 and body["orders"] == 1
    assert {p["platform"]: p["devices"] for p in body["platforms"]} == {
        "web": 1,
        "ios": 1,
        "android": 1,
    }
    top = body["top_products"][0]
    assert top["product_id"] == coco
    assert (top["views"], top["devices"], top["carts"], top["ordered"]) == (4, 2, 1, 2)
    assert body["top_searches"][0] == {
        "query": "baccarat",
        "searches": 2,
        "devices": 2,
        "results": 0,
    }
    assert [s["query"] for s in body["not_found"]] == ["baccarat"]
    assert sum(d["views"] for d in body["daily"]) == 4
    # Every day of the period, the quiet ones as zeros, today last.
    assert len(body["daily"]) == 7 and body["daily"][-1]["views"] == 4

    # The owner's alone.
    assert client.get("/api/admin/analytics", headers=auth(UserRole.cashier)).status_code == 403
    assert client.get("/api/admin/analytics", headers=auth()).status_code == 403


def test_a_flood_is_dropped_quietly(client, db, catalog):
    coco = catalog["coco50"].product_id
    for _ in range(35):
        _send(client, [{"kind": "view", "product_id": coco}])
    assert len(db.scalars(select(AnalyticsEvent)).all()) == 30
