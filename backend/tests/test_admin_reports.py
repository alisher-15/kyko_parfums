"""The overview's period and today's till, the orders list's filters and counts, the till's
«Итоги смены» and «Продажи» in «Аналитика»."""

from datetime import datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import update

from app.config import get_settings
from app.models import (
    DocumentStatus,
    Order,
    OrderReturn,
    StockCount,
    StockReceipt,
    UserRole,
)
from app.services.promotions import shop_today
from tests.conftest import login, make_user
from tests.test_orders import CHECKOUT


def sale(client, headers, variant_id, quantity=1, payment="cash"):
    r = client.post(
        "/api/admin/store/sales",
        json={
            "items": [{"variant_id": variant_id, "quantity": quantity}],
            "payment_method": payment,
        },
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return r.json()


def give_back(client, headers, order, quantity=1, method="cash"):
    r = client.post(
        f"/api/admin/orders/{order['id']}/returns",
        json={
            "items": [{"order_item_id": order["items"][0]["id"], "quantity": quantity}],
            "refund_method": method,
        },
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return r.json()


def days_ago(db, order_id, days):
    """Move an order (and its returns, unless moved on their own) back in time."""
    when = datetime.now(ZoneInfo(get_settings().timezone)) - timedelta(days=days)
    db.execute(update(Order).where(Order.id == order_id).values(created_at=when))
    db.commit()


def return_days_ago(db, order_id, days):
    when = datetime.now(ZoneInfo(get_settings().timezone)) - timedelta(days=days)
    db.execute(update(OrderReturn).where(OrderReturn.order_id == order_id).values(created_at=when))
    db.commit()


def online(client, headers, variant_id, quantity=1, **extra):
    item = {"variant_id": variant_id, "quantity": quantity}
    r = client.post("/api/orders", json={**CHECKOUT, **extra, "items": [item]}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def deliver(client, h, order_id):
    for st in ("shipped", "delivered"):
        r = client.patch(f"/api/admin/orders/{order_id}", json={"status": st}, headers=h)
        assert r.status_code == 200, r.text


# ---------- The overview ----------


def test_today_in_the_shop_is_todays_sales_less_their_own_returns(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50 = catalog["coco50"].id
    old = sale(client, h, coco50, 2)  # 200, yesterday
    days_ago(db, old["id"], 1)
    today = sale(client, h, coco50, 3)  # 300, today
    give_back(client, h, today, 1)  # −100 of today's sale
    give_back(client, h, old, 1)  # −100 given back today for yesterday's sale

    s = client.get("/api/admin/stats", headers=h).json()
    assert s["store_sales_today"] == 1
    assert s["store_sales_net_today"] == 200
    assert s["store_refunds_today_older"] == 100
    # As installed apps read it: today's sales less every refund given today.
    assert s["store_revenue_today"] == 100
    # The all-time figures are as before: everything delivered, less every return.
    assert (s["revenue_total"], s["refunds_total"]) == (300, 200)
    assert s["period_days"] is None


def test_the_overview_money_follows_the_period(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50 = catalog["coco50"].id
    sale(client, h, coco50, 1)  # 100, today
    week_old = sale(client, h, coco50, 2)  # 200, 6 days ago: inside «7 дней»
    days_ago(db, week_old["id"], 6)
    month_old = sale(client, h, coco50, 4)  # 400, 20 days ago
    days_ago(db, month_old["id"], 20)
    give_back(client, h, month_old, 1)  # −100: a return of the old sale
    buyer = auth()
    pending = online(client, buyer, coco50)  # not delivered: never revenue
    assert pending["status"] == "new"

    def money(days=None):
        params = {} if days is None else {"days": days}
        s = client.get("/api/admin/stats", params=params, headers=h).json()
        return s["revenue_total"], s["refunds_total"], s["delivered_orders"], s["period_days"]

    assert money(1) == (100, 0, 1, 1)
    assert money(7) == (300, 0, 2, 7)
    assert money(30) == (600, 100, 3, 30)
    assert money() == (600, 100, 3, None)
    s = client.get("/api/admin/stats", params={"days": 7}, headers=h).json()
    assert s["revenue_by_channel"] == {"online": 0, "store": 300}
    # In progress and the stock are not of a period.
    assert s["pending_orders"] == 1
    assert client.get("/api/admin/stats", params={"days": 0}, headers=h).status_code == 422


def test_the_overview_counts_drafts_to_post(client, auth, db):
    h = auth(UserRole.admin)
    db.add_all(
        [
            StockReceipt(status=DocumentStatus.draft),
            StockReceipt(status=DocumentStatus.posted),
            StockCount(status=DocumentStatus.draft),
        ]
    )
    db.commit()
    s = client.get("/api/admin/stats", headers=h).json()
    assert (s["receipts_draft"], s["counts_draft"]) == (1, 1)


def test_products_in_stock_filter(client, auth, catalog):
    h = auth(UserRole.admin)
    r = client.get("/api/admin/products", params={"stock_state": "in"}, headers=h).json()
    # Coco has 10 and 2; Sauvage has none, the others no volumes.
    assert [p["name"] for p in r["items"]] == ["Coco Mademoiselle"]


# ---------- The orders list ----------


def test_orders_by_day_with_returns_and_by_buyer(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50 = catalog["coco50"].id
    make_user(db, "shop@example.com", UserRole.retail)
    buyer = login(client, "shop@example.com")
    mine = online(client, buyer, coco50)
    returned = sale(client, h, coco50, 2)
    give_back(client, h, returned)
    yesterday = sale(client, h, coco50)
    days_ago(db, yesterday["id"], 1)
    old = sale(client, h, coco50)
    days_ago(db, old["id"], 10)

    def ids(**params):
        r = client.get("/api/admin/orders", params=params, headers=h)
        assert r.status_code == 200, r.text
        return sorted(o["id"] for o in r.json()["items"])

    today = shop_today(db)
    assert ids(date_from=today, date_to=today) == sorted([mine["id"], returned["id"]])
    day = today - timedelta(days=1)
    assert ids(date_from=day, date_to=day) == [yesterday["id"]]
    assert ids(date_from=today - timedelta(days=6)) == sorted(
        [mine["id"], returned["id"], yesterday["id"]]
    )
    assert ids(date_to=today - timedelta(days=2)) == [old["id"]]
    assert ids(has_returns=True) == [returned["id"]]
    assert len(ids(has_returns=False)) == 3
    me = client.get("/api/me", headers=buyer).json()
    assert ids(user_id=me["id"]) == [mine["id"]]
    listed = client.get("/api/admin/orders", params={"user_id": me["id"]}, headers=h).json()
    assert listed["items"][0]["user_id"] == me["id"]

    # The status buttons' numbers follow the other filters, not the status.
    counts = client.get("/api/admin/orders/counts", headers=h).json()
    assert counts["total"] == 4
    assert counts["by_status"]["new"] == 1 and counts["by_status"]["delivered"] == 3
    counts = client.get(
        "/api/admin/orders/counts", params={"channel": "store", "date_from": today}, headers=h
    ).json()
    assert counts == {
        "total": 1,
        "by_status": {
            "new": 0,
            "processing": 0,
            "shipped": 0,
            "delivered": 1,
            "cancelled": 0,
        },
    }
    counts = client.get("/api/admin/orders/counts", params={"q": "Анна"}, headers=h).json()
    assert counts["total"] == 1
    # The cashier and the warehouse see the orders; a customer doesn't.
    assert client.get("/api/admin/orders/counts", headers=auth(UserRole.cashier)).status_code == 200
    assert client.get("/api/admin/orders/counts", headers=auth()).status_code == 403


# ---------- «Итоги смены» ----------


def test_shift_summary_by_payment_mine_and_everyones(client, auth, catalog, db):
    owner = auth(UserRole.admin)
    cashier = auth(UserRole.cashier)
    coco50 = catalog["coco50"].id
    sale(client, cashier, coco50, 2, "cash")  # 200
    kaspi = sale(client, cashier, coco50, 1, "transfer")  # 100
    sale(client, owner, coco50, 1, "card")  # 100, the owner's
    give_back(client, cashier, kaspi, 1, method="transfer")
    old = sale(client, cashier, coco50, 1, "cash")
    days_ago(db, old["id"], 3)
    return_days_ago(db, old["id"], 3)

    mine = client.get("/api/admin/store/summary", headers=cashier).json()
    assert mine["date"] == shop_today(db).isoformat()
    assert mine["everyone"] is None
    m = mine["mine"]
    assert (m["sales"], m["sales_total"], m["refunds"], m["refunds_total"], m["net_total"]) == (
        2,
        300,
        1,
        100,
        200,
    )
    assert [(p["method"], p["sales_total"], p["refunds_total"]) for p in m["by_payment"]] == [
        ("cash", 200, 0),
        ("transfer", 100, 100),
    ]

    everyone = client.get("/api/admin/store/summary", headers=owner).json()
    assert everyone["mine"]["sales_total"] == 100
    e = everyone["everyone"]
    assert (e["sales"], e["sales_total"], e["net_total"]) == (3, 400, 300)
    assert [p["method"] for p in e["by_payment"]] == ["cash", "card", "transfer"]

    day = (shop_today(db) - timedelta(days=3)).isoformat()
    then = client.get("/api/admin/store/summary", params={"date": day}, headers=cashier).json()
    assert (then["mine"]["sales_total"], then["mine"]["refunds_total"]) == (100, 0)
    # The warehouse reads the till's search, not its shift; customers nothing.
    assert (
        client.get("/api/admin/store/summary", headers=auth(UserRole.warehouse)).status_code == 403
    )
    assert client.get("/api/admin/store/summary", headers=auth()).status_code == 403


# ---------- «Продажи» ----------


def test_sales_report(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50, coco100, sauvage = (
        catalog["coco50"],
        catalog["coco100"],
        catalog["sauvage100"],
    )
    coco50.cost_price = Decimal(60)
    sauvage.cost_price = Decimal(50)
    sauvage.stock = 10
    db.commit()
    buyer = auth()
    site = online(client, buyer, coco50.id, 2, platform="web")  # 200, kept even undelivered
    app = online(client, buyer, sauvage.id, 1, platform="ios")  # 90
    cancelled = online(client, buyer, coco100.id, 1)
    client.patch(f"/api/admin/orders/{cancelled['id']}", json={"status": "cancelled"}, headers=h)
    store = sale(client, h, coco100.id, 2, "card")  # 300, no cost known
    give_back(client, h, store, 1)  # −150
    gone = sale(client, h, sauvage.id, 1, "cash")  # 90, all returned: not a sale
    give_back(client, h, gone, 1)
    old = sale(client, h, coco50.id, 1)
    days_ago(db, old["id"], 40)
    assert site["status"] == app["status"] == "new"

    r = client.get("/api/admin/analytics/sales", params={"days": 30}, headers=h)
    assert r.status_code == 200, r.text
    s = r.json()
    assert (s["days"], s["revenue"], s["orders"]) == (30, 200 + 90 + 150, 3)
    assert s["average_check"] == round((200 + 90 + 150) / 3)
    # Margin over the units with a known cost: coco 50 (100 − 60) × 2, Sauvage (90 − 50).
    assert (s["gross_profit"], s["costed_revenue"]) == (80 + 40, 290)
    assert [(p["name"], p["units"], p["revenue"]) for p in s["top_by_revenue"]] == [
        ("Coco Mademoiselle", 3, 350),
        ("Sauvage", 1, 90),
    ]
    assert [(p["name"], p["gross_profit"]) for p in s["top_by_profit"]] == [
        ("Coco Mademoiselle", 80),
        ("Sauvage", 40),
    ]
    assert [(b["brand"], b["revenue"]) for b in s["by_brand"]] == [("Chanel", 350), ("Dior", 90)]
    assert {c["channel"]: (c["orders"], c["revenue"]) for c in s["by_channel"]} == {
        "site": (1, 200),
        "app": (1, 90),
        "store": (1, 150),
    }
    assert {p["method"]: p["revenue"] for p in s["by_payment"]} == {None: 290, "card": 150}

    everything = client.get("/api/admin/analytics/sales", params={"days": 60}, headers=h).json()
    assert everything["revenue"] == 540
    # The owner's alone, as all of «Аналитика».
    assert (
        client.get("/api/admin/analytics/sales", headers=auth(UserRole.cashier)).status_code == 403
    )
    today_only = client.get("/api/admin/analytics/sales", params={"days": 1}, headers=h).json()
    assert today_only["orders"] == 3


def test_an_existing_customer_taken_on_as_cashier_opens_the_till_summary(client, auth, db):
    """«Пользователи» offers a customer the cashier and warehouse roles (behind a confirm in the
    clients): the server takes the change, and their next request sees the till."""
    owner = auth(UserRole.admin)
    user_id = make_user(db, "buyer-to-staff@example.com").id
    customer = login(client, "buyer-to-staff@example.com")
    assert client.get("/api/admin/store/summary", headers=customer).status_code == 403
    r = client.patch(f"/api/admin/users/{user_id}", json={"role": "cashier"}, headers=owner)
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "cashier"
    staff = login(client, "buyer-to-staff@example.com")
    assert client.get("/api/admin/store/summary", headers=staff).status_code == 200


def test_shift_summary_counts_cash_given_back_for_a_site_order(client, auth, catalog, db):
    """A parcel brought back to the shop: the cash leaves the till's drawer, so the shift counts
    it, and says how much of the refunds were for site orders."""
    owner = auth(UserRole.admin)
    cashier = auth(UserRole.cashier)
    coco50 = catalog["coco50"].id
    sale(client, cashier, coco50, 2, "cash")  # 200
    parcel = online(client, auth(), coco50, 1)
    deliver(client, owner, parcel["id"])
    give_back(client, cashier, parcel, 1, method="cash")  # −100 from the drawer

    m = client.get("/api/admin/store/summary", headers=cashier).json()["mine"]
    assert (m["sales_total"], m["refunds_total"], m["net_total"]) == (200, 100, 100)
    assert (m["online_refunds"], m["online_refunds_total"]) == (1, 100)
    assert [(p["method"], p["net_total"]) for p in m["by_payment"]] == [("cash", 100)]
    e = client.get("/api/admin/store/summary", headers=owner).json()["everyone"]
    assert (e["refunds_total"], e["online_refunds_total"]) == (100, 100)


def test_a_customer_taken_on_as_staff_leaves_the_wholesale_requests(client, auth, db):
    owner = auth(UserRole.admin)
    user = make_user(db, "wants-wholesale@example.com")
    user.wholesale_requested = True
    user.requested_role = UserRole.wholesale
    user.upgrade_request_note = "магазин в Шымкенте"
    db.commit()
    before = client.get("/api/admin/stats", headers=owner).json()["wholesale_requests"]
    r = client.patch(f"/api/admin/users/{user.id}", json={"role": "warehouse"}, headers=owner)
    assert r.status_code == 200, r.text
    assert r.json()["wholesale_requested"] is False
    db.expire_all()
    assert (user.requested_role, user.upgrade_request_note) == (None, None)
    after = client.get("/api/admin/stats", headers=owner).json()["wholesale_requests"]
    assert after == before - 1
