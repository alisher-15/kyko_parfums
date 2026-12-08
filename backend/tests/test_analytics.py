"""The shop's own statistics: anonymous events in, the owner's report out."""

from sqlalchemy import select, text

from app.models import AnalyticsEvent, UserRole
from app.services.throttle import guest_orders, guest_orders_per_phone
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


def test_a_flood_is_dropped_quietly(client, db, catalog, monkeypatch):
    from app.routers import analytics as router

    coco = catalog["coco50"].product_id
    # Counted in events, not batches: three full batches fill a device's minute.
    for _ in range(3):
        _send(client, [{"kind": "view", "product_id": coco}] * 50)
    assert len(db.scalars(select(AnalyticsEvent)).all()) == router.per_device.limit == 120
    _send(client, [{"kind": "view", "product_id": coco}])
    assert len(db.scalars(select(AnalyticsEvent)).all()) == 120

    # All devices together: the last batch is cut to what is left of the minute.
    monkeypatch.setattr(router.everyone, "limit", 130)
    _send(client, [{"kind": "view", "product_id": coco}] * 20, device="device-other-01")
    assert len(db.scalars(select(AnalyticsEvent)).all()) == 130


def test_an_odd_or_unknown_event_never_loses_the_batch(client, db, catalog):
    coco = catalog["coco50"].product_id
    _send(
        client,
        [
            # A kind this server doesn't know yet (an app updated over the air first).
            {"kind": "promo_click", "promotion_id": 3},
            {"kind": ["view"]},
            {"product_id": coco},
            {"kind": "view", "product_id": 0},
            {"kind": "search", "query": "x" * 500, "results": 1},
            {"kind": "view", "product_id": coco, "some_new_field": 1},
            {"kind": "cart", "product_id": coco},
        ],
    )
    rows = db.scalars(select(AnalyticsEvent).order_by(AnalyticsEvent.id)).all()
    assert [r.kind.value for r in rows] == ["view", "cart"]


def test_sessions_and_whatsapp_clicks(client, db, catalog):
    _send(
        client,
        [
            {
                "kind": "session_start",
                "source": " instagram ",
                "medium": "social",
                "campaign": "x" * 300,
                "referrer": "https://www.Instagram.com/stories/kyko?igsh=1",
                "context": "dropped",
            },
            {"kind": "whatsapp_click", "context": "product"},
            {"kind": "whatsapp_click"},
        ],
    )
    r = client.post(
        "/api/events",
        json={
            "device": "phone-000000001",
            "platform": "ios",
            "app_version": "1.2.0",
            "events": [{"kind": "session_start"}, {"kind": "whatsapp_click", "context": "home"}],
        },
    )
    assert r.status_code == 204
    rows = db.scalars(select(AnalyticsEvent).order_by(AnalyticsEvent.id)).all()
    assert [r.kind.value for r in rows] == [
        "session_start",
        "whatsapp_click",
        "whatsapp_click",
        "session_start",
        "whatsapp_click",
    ]
    assert rows[0].props == {
        "source": "instagram",
        "medium": "social",
        "campaign": "x" * 100,
        "referrer": "instagram.com",
    }
    assert rows[0].app_version is None and rows[0].product_id is None
    assert rows[1].props == {"context": "product"} and rows[2].props is None
    assert rows[3].props is None and rows[3].app_version == "1.2.0"
    assert rows[3].platform == "ios"


def test_report_counts_sessions_whatsapp_and_orders_by_platform(client, db, catalog, auth):
    _send(
        client,
        [
            {"kind": "session_start", "source": "instagram"},
            {"kind": "session_start", "referrer": "https://google.com/search?q=kyko"},
            {"kind": "session_start"},
            {"kind": "whatsapp_click", "context": "product"},
            {"kind": "whatsapp_click", "context": "product"},
            {"kind": "whatsapp_click", "context": "home"},
        ],
    )
    _send(client, [{"kind": "session_start"}], device="phone-000000001", platform="android")
    items = [{"variant_id": catalog["coco50"].id, "quantity": 1}]
    for origin in (
        {"platform": "web", "source": "instagram"},
        {"platform": "web", "source": "instagram"},
        {"platform": "android", "app_version": "1.0.0"},
        {},  # an app from before
    ):
        r = client.post("/api/orders", json={**CHECKOUT, "items": items, **origin})
        assert r.status_code == 201, r.text
        # Guests: a few orders an hour per phone.
        guest_orders.clear()
        guest_orders_per_phone.clear()

    body = client.get("/api/admin/analytics?days=7", headers=auth(UserRole.admin)).json()
    assert body["sessions"] == 4 and body["whatsapp_clicks"] == 3
    assert body["devices"] == 2 and body["orders"] == 4
    assert body["whatsapp_contexts"] == [
        {"context": "product", "clicks": 2},
        {"context": "home", "clicks": 1},
    ]
    assert body["orders_by_platform"] == [
        {"platform": "web", "orders": 2},
        {"platform": "android", "orders": 1},
        {"platform": None, "orders": 1},
    ]
    assert body["sources"] == [
        {"source": "instagram", "sessions": 1, "orders": 2},
        {"source": None, "sessions": 1, "orders": 0},
        {"source": "google.com", "sessions": 1, "orders": 0},
    ]
    assert body["daily"][-1]["sessions"] == 4


def test_events_without_props_keep_sql_null(client, db):
    _send(client, [{"kind": "session_start"}])
    assert db.scalar(text("SELECT count(*) FROM analytics_events WHERE props IS NULL")) == 1
