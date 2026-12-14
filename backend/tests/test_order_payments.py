"""Orders the staff enter for a customer («Новый заказ»), payments marked on orders not sold at
the till and counted in «Итоги смены», returns given only by the owner and cashiers (once per
press), the till's discount in whole tenge and the fiscal check's number."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from app.config import get_settings
from app.models import Order, ProductVariant, UserRole
from app.services import telegram
from tests.conftest import login, make_user
from tests.test_orders import CHECKOUT


def new_order(client, headers, items, **fields):
    body = {"taken_via": "whatsapp", "items": items, **fields}
    if "customer_id" not in fields:
        body.setdefault("contact_name", "Айгерим")
        body.setdefault("contact_phone", "+7 701 555 44 33")
    return client.post("/api/admin/orders", json=body, headers=headers)


def line(variant, quantity=1):
    return {"variant_id": variant.id, "quantity": quantity}


def summary(client, headers):
    return client.get("/api/admin/store/summary", headers=headers).json()


def pay(client, headers, order_id, **body):
    return client.post(f"/api/admin/orders/{order_id}/payment", json=body, headers=headers)


def deliver(client, headers, order_id):
    for st in ("shipped", "delivered"):
        r = client.patch(f"/api/admin/orders/{order_id}", json={"status": st}, headers=headers)
        assert r.status_code == 200, r.text


# ---------- «Новый заказ» ----------


def test_cashier_enters_a_whatsapp_order_for_a_guest(client, auth, catalog, db, monkeypatch):
    sent = []
    monkeypatch.setattr(telegram, "enabled", lambda: True)
    monkeypatch.setattr(telegram, "send_to_all", lambda *a: sent.append(a))
    cashier = auth(UserRole.cashier)
    coco50, coco100 = catalog["coco50"], catalog["coco100"]  # 10 and 2 in stock

    # The form's prices first: a guest pays retail.
    quote = client.post(
        "/api/admin/orders/quote",
        json={"items": [line(coco50, 2), line(coco100, 3)]},
        headers=cashier,
    ).json()
    assert (quote["total"], quote["price_tier"]) == (2 * 100 + 3 * 150, "retail")

    r = new_order(
        client,
        cashier,
        [line(coco50, 2), line(coco100, 3)],
        delivery_city="Алматы",
        admin_note="Оплатит Kaspi",
        expected_total=650,
    )
    assert r.status_code == 201, r.text
    o = r.json()
    assert (o["channel"], o["status"], o["taken_via"], o["user_id"]) == (
        "online",
        "new",
        "whatsapp",
        None,
    )
    assert (o["contact_name"], o["contact_phone"], o["delivery_city"]) == (
        "Айгерим",
        "+7 701 555 44 33",
        "Алматы",
    )
    assert o["admin_note"] == "Оплатит Kaspi"
    assert o["created_by_email"] == "cashier1@example.com"
    assert o["total_amount"] == 650
    assert o["events"][0]["message"] == "Заказ принят в WhatsApp и оформлен менеджером"
    # Stock is taken as a checkout takes it: what the shop lacks is a backorder.
    db.expire_all()
    assert (db.get(ProductVariant, coco50.id).stock, db.get(ProductVariant, coco100.id).stock) == (
        8,
        -1,
    )
    assert {i["volume_ml"]: i["backordered"] for i in o["items"]} == {50: 0, 100: 1}
    # The staff made it: no Telegram about a «new order on the site».
    assert sent == []
    listed = client.get("/api/admin/orders", headers=cashier).json()["items"]
    assert (listed[0]["id"], listed[0]["taken_via"], listed[0]["paid_at"]) == (
        o["id"],
        "whatsapp",
        None,
    )


def test_new_order_is_priced_for_the_chosen_customer(client, auth, catalog, db):
    owner = auth(UserRole.admin)
    shop = make_user(db, "shop@example.com", UserRole.wholesale)
    shop.full_name, shop.phone = "ТОО Аромат", "+7 777 000 11 22"
    db.commit()
    coco50 = catalog["coco50"]
    quote = client.post(
        "/api/admin/orders/quote",
        json={"customer_id": shop.id, "items": [line(coco50, 3)]},
        headers=owner,
    ).json()
    assert (quote["total"], quote["price_tier"]) == (240, "wholesale")
    # The form showed another total (prices changed meanwhile): refused, nothing taken.
    r = new_order(
        client, owner, [line(coco50, 3)], customer_id=shop.id, taken_via="phone", expected_total=300
    )
    assert r.status_code == 409
    assert "240" in r.json()["detail"]
    db.expire_all()
    assert db.get(ProductVariant, coco50.id).stock == 10

    r = new_order(client, owner, [line(coco50, 3)], customer_id=shop.id, taken_via="phone")
    assert r.status_code == 201, r.text
    o = r.json()
    assert (o["user_id"], o["customer_role"], o["total_amount"]) == (shop.id, "wholesale", 240)
    assert (o["contact_name"], o["contact_phone"], o["contact_email"]) == (
        "ТОО Аромат",
        "+7 777 000 11 22",
        "shop@example.com",
    )
    assert o["items"][0]["price_tier"] == "wholesale"
    assert o["events"][0]["message"] == "Заказ принят по телефону и оформлен менеджером"
    # The customer sees it in their account like their own checkout.
    mine = client.get("/api/orders", headers=login(client, "shop@example.com")).json()
    assert [i["id"] for i in mine["items"]] == [o["id"]]


def test_new_order_checks(client, auth, catalog):
    owner = auth(UserRole.admin)
    coco50 = catalog["coco50"]
    # A guest needs a name and a whole phone number.
    assert new_order(client, owner, [line(coco50)], contact_name="").status_code == 422
    assert new_order(client, owner, [line(coco50)], contact_phone="123").status_code == 422
    assert new_order(client, owner, [line(coco50)], customer_id=9999).status_code == 404
    assert new_order(client, owner, [line(coco50)], taken_via="telegram").status_code == 422
    assert new_order(client, owner, []).status_code == 422
    # What customers can't buy, the staff can't order for them either.
    r = new_order(client, owner, [line(coco50), {"variant_id": 999999, "quantity": 1}])
    assert r.status_code == 409
    assert r.json()["detail"]["variant_ids"] == [999999]

    # Money changes hands: the warehouse and customers don't take orders.
    for h in (auth(UserRole.warehouse), auth()):
        assert new_order(client, h, [line(coco50)]).status_code == 403
        r = client.post("/api/admin/orders/quote", json={"items": [line(coco50)]}, headers=h)
        assert r.status_code == 403


def test_new_order_is_never_a_staff_accounts(client, auth, catalog, db):
    """The customer of a manual order is a customer: a staff account would get the order in its
    own «Мои заказы» and the buyer none (the till may still sell to an employee)."""
    owner = auth(UserRole.admin)
    coco50 = catalog["coco50"]
    for role in (UserRole.cashier, UserRole.warehouse, UserRole.admin):
        staff = make_user(db, f"staff-{role.value}@example.com", role)
        r = new_order(client, owner, [line(coco50)], customer_id=staff.id)
        assert r.status_code == 422
        assert "сотрудника" in r.json()["detail"]
        r = client.post(
            "/api/admin/orders/quote",
            json={"customer_id": staff.id, "items": [line(coco50)]},
            headers=owner,
        )
        assert r.status_code == 422
    db.expire_all()
    assert db.get(ProductVariant, coco50.id).stock == 10
    buyer = make_user(db, "buyer@example.com", UserRole.retail)
    assert new_order(client, owner, [line(coco50)], customer_id=buyer.id).status_code == 201


def test_new_order_retried_with_its_key_is_placed_once(client, auth, catalog, db):
    cashier, other = auth(UserRole.cashier), auth(UserRole.admin)
    coco50 = catalog["coco50"]
    first = new_order(client, cashier, [line(coco50, 2)], request_key="whatsapp-order-0001")
    again = new_order(client, cashier, [line(coco50, 2)], request_key="whatsapp-order-0001")
    assert (first.status_code, again.status_code) == (201, 201)
    assert first.json()["id"] == again.json()["id"]
    db.expire_all()
    assert db.get(ProductVariant, coco50.id).stock == 8
    # A key is its maker's: another staff member's request with it is refused.
    r = new_order(client, other, [line(coco50, 2)], request_key="whatsapp-order-0001")
    assert r.status_code == 409


# ---------- Payments of orders not sold at the till ----------


def test_marked_payment_counts_in_the_shift_and_only_the_owner_takes_it_back(
    client, auth, catalog, db
):
    owner, cashier, warehouse = (
        auth(UserRole.admin),
        auth(UserRole.cashier),
        auth(UserRole.warehouse),
    )
    coco50 = catalog["coco50"]
    site = client.post("/api/orders", json={**CHECKOUT, "items": [line(coco50, 2)]}, headers=auth())
    order = site.json()
    url = f"/api/admin/orders/{order['id']}/payment"

    assert client.post(url, json={"method": "cash"}, headers=warehouse).status_code == 403
    future = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    assert (
        client.post(url, json={"method": "cash", "paid_at": future}, headers=cashier).status_code
        == 422
    )
    old = (datetime.now(UTC) - timedelta(days=40)).isoformat()
    assert (
        client.post(url, json={"method": "cash", "paid_at": old}, headers=cashier).status_code
        == 422
    )

    r = client.post(url, json={"method": "transfer", "fiscal_receipt": " 000123 "}, headers=cashier)
    assert r.status_code == 200, r.text
    o = r.json()
    assert (o["payment_method"], o["paid_amount"], o["fiscal_receipt"]) == (
        "transfer",
        200,
        "000123",
    )
    assert o["paid_by_email"] == "cashier2@example.com" and o["paid_at"]
    assert o["events"][-1]["message"] == (
        "Оплата получена: Kaspi / перевод, 200 ₸. Фискальный чек № 000123"
    )
    assert client.post(url, json={"method": "cash"}, headers=cashier).status_code == 409

    # «Итоги смены»: the cashier's and everyone's, beside the till's own sales.
    client.post(
        "/api/admin/store/sales",
        json={"items": [line(coco50)], "payment_method": "transfer"},
        headers=cashier,
    )
    m = summary(client, cashier)["mine"]
    assert (m["sales"], m["sales_total"], m["online_payments"], m["online_payments_total"]) == (
        2,
        300,
        1,
        200,
    )
    assert [(p["method"], p["sales"], p["sales_total"]) for p in m["by_payment"]] == [
        ("transfer", 2, 300)
    ]
    e = summary(client, owner)
    assert e["mine"]["sales_total"] == 0
    assert (e["everyone"]["sales_total"], e["everyone"]["online_payments_total"]) == (300, 200)

    # A paid order isn't cancelled: the money would stay in the shift as received.
    patch = f"/api/admin/orders/{order['id']}"
    r = client.patch(patch, json={"status": "cancelled"}, headers=cashier)
    assert r.status_code == 409
    assert "оплачен" in r.json()["detail"]

    # Taking the mark back is the owner's; the payment leaves the shift.
    assert client.delete(url, headers=cashier).status_code == 403
    r = client.delete(url, headers=owner)
    assert r.status_code == 200
    o = r.json()
    assert (o["paid_at"], o["payment_method"], o["paid_amount"]) == (None, None, None)
    assert o["events"][-1]["message"] == "Отметка об оплате снята"
    assert client.delete(url, headers=owner).status_code == 409
    assert summary(client, cashier)["mine"]["online_payments"] == 0
    assert client.patch(patch, json={"status": "cancelled"}, headers=cashier).status_code == 200
    # A cancelled order isn't paid.
    assert client.post(url, json={"method": "cash"}, headers=cashier).status_code == 409


def test_payment_dated_earlier_counts_on_its_day(client, auth, catalog, db):
    cashier = auth(UserRole.cashier)
    r = new_order(client, cashier, [line(catalog["coco50"])])
    order_id = r.json()["id"]
    yesterday = datetime.now(UTC) - timedelta(days=1)
    r = client.post(
        f"/api/admin/orders/{order_id}/payment",
        json={"method": "card", "paid_at": yesterday.isoformat()},
        headers=cashier,
    )
    assert r.status_code == 200, r.text
    paid = db.get(Order, order_id).paid_at
    day = paid.astimezone(ZoneInfo(get_settings().timezone)).date().isoformat()
    then = client.get("/api/admin/store/summary", params={"date": day}, headers=cashier).json()
    assert (then["mine"]["online_payments"], then["mine"]["sales_total"]) == (1, 100)
    assert summary(client, cashier)["mine"]["online_payments"] == 0


def test_till_sale_is_not_marked_and_keeps_its_fiscal_number(client, auth, catalog):
    cashier, warehouse = auth(UserRole.cashier), auth(UserRole.warehouse)
    r = client.post(
        "/api/admin/store/sales",
        json={"items": [line(catalog["coco50"])], "payment_method": "cash", "fiscal_receipt": "77"},
        headers=cashier,
    )
    sale = r.json()
    assert (sale["fiscal_receipt"], sale["paid_at"]) == ("77", None)
    url = f"/api/admin/orders/{sale['id']}"
    assert (
        client.post(f"{url}/payment", json={"method": "cash"}, headers=cashier).status_code == 409
    )
    # The number typed later, by the till's staff only.
    assert client.patch(url, json={"fiscal_receipt": "78"}, headers=warehouse).status_code == 403
    r = client.patch(url, json={"fiscal_receipt": "78"}, headers=cashier)
    assert r.json()["fiscal_receipt"] == "78"
    assert r.json()["events"][-1]["message"] == "Фискальный чек № 78"
    # Left out of the request: no change.
    r = client.patch(url, json={"admin_note": "Пакет"}, headers=cashier)
    assert r.json()["fiscal_receipt"] == "78"
    # Sent blank (or null): cleared, a number typed on the wrong sale say; the warehouse can't.
    assert client.patch(url, json={"fiscal_receipt": ""}, headers=warehouse).status_code == 403
    r = client.patch(url, json={"fiscal_receipt": " "}, headers=cashier).json()
    assert r["fiscal_receipt"] is None
    assert r["events"][-1]["message"] == "Номер фискального чека убран"
    events = len(r["events"])
    r = client.patch(url, json={"fiscal_receipt": None}, headers=cashier).json()
    assert (r["fiscal_receipt"], len(r["events"])) == (None, events)  # nothing to clear


def test_paid_order_lines_are_not_edited(client, auth, catalog, db):
    """A payment holds the order's sum then (`paid_amount`, «Итоги смены»): its lines don't
    change until the owner takes the mark back, as with a cancel."""
    owner, cashier = auth(UserRole.admin), auth(UserRole.cashier)
    coco50, coco100 = catalog["coco50"], catalog["coco100"]
    order = new_order(client, cashier, [line(coco50, 2)]).json()
    item_id = order["items"][0]["id"]
    pay(client, cashier, order["id"], method="cash")
    url = f"/api/admin/orders/{order['id']}/items"
    edits = (
        {"items": [{"order_item_id": item_id, "quantity": 1}]},
        {"items": [{"order_item_id": item_id, "quantity": 3}]},
        {"items": [], "add": [line(coco100)]},
        {"items": [{"order_item_id": item_id, "quantity": 1}], "dry_run": True},
    )
    for body in edits:
        r = client.patch(url, json=body, headers=cashier)
        assert r.status_code == 409, body
        assert "оплачен" in r.json()["detail"] and "снимает отметку" in r.json()["detail"]
    db.expire_all()
    assert db.get(ProductVariant, coco50.id).stock == 8
    o = client.get(f"/api/admin/orders/{order['id']}", headers=cashier).json()
    assert (o["total_amount"], o["paid_amount"], len(o["items"])) == (200, 200, 1)
    assert summary(client, cashier)["mine"]["online_payments_total"] == 200

    # The owner takes the mark back: the order is edited, then marked paid at the new sum.
    client.delete(f"/api/admin/orders/{order['id']}/payment", headers=owner)
    r = client.patch(url, json=edits[0], headers=cashier)
    assert r.status_code == 200, r.text
    assert r.json()["total_amount"] == 100
    assert pay(client, cashier, order["id"], method="cash").json()["paid_amount"] == 100


def test_customer_does_not_cancel_a_paid_order(client, auth, catalog):
    buyer, cashier = auth(), auth(UserRole.cashier)
    order = client.post(
        "/api/orders", json={**CHECKOUT, "items": [line(catalog["coco50"])]}, headers=buyer
    ).json()
    client.post(
        f"/api/admin/orders/{order['id']}/payment", json={"method": "card"}, headers=cashier
    )
    r = client.post(f"/api/orders/{order['id']}/cancel", headers=buyer)
    assert r.status_code == 409
    assert "оплачен" in r.json()["detail"]


# ---------- Returns ----------


def test_returns_are_the_owners_and_cashiers_and_recorded_once(client, auth, catalog, db):
    owner, cashier, warehouse = (
        auth(UserRole.admin),
        auth(UserRole.cashier),
        auth(UserRole.warehouse),
    )
    coco50 = catalog["coco50"]
    sale = client.post(
        "/api/admin/store/sales", json={"items": [line(coco50, 3)]}, headers=cashier
    ).json()
    url = f"/api/admin/orders/{sale['id']}/returns"
    item = {"order_item_id": sale["items"][0]["id"], "quantity": 1}
    body = {"items": [item], "refund_method": "cash", "request_key": "return-press-0001"}

    assert client.post(url, json=body, headers=warehouse).status_code == 403
    # How the money went back is required: «Итоги смены» count it by that.
    assert client.post(url, json={"items": [item]}, headers=cashier).status_code == 422

    first = client.post(url, json=body, headers=cashier)
    again = client.post(url, json=body, headers=cashier)
    assert (first.status_code, again.status_code) == (201, 201)
    assert len(again.json()["returns"]) == 1 and again.json()["returned_amount"] == 100
    db.expire_all()
    assert db.get(ProductVariant, coco50.id).stock == 8  # 10 − 3 + 1, once
    # The key is the press's: by another staff member or on another order it is refused.
    assert client.post(url, json=body, headers=owner).status_code == 409
    other = client.post(
        "/api/admin/store/sales", json={"items": [line(coco50)]}, headers=cashier
    ).json()
    item2 = {"order_item_id": other["items"][0]["id"], "quantity": 1}
    r = client.post(
        f"/api/admin/orders/{other['id']}/returns",
        json={**body, "items": [item2]},
        headers=cashier,
    )
    assert r.status_code == 409
    # Older apps send no key: every press is a return.
    plain = {"items": [item], "refund_method": "card"}
    assert client.post(url, json=plain, headers=owner).status_code == 201
    assert len(client.post(url, json=plain, headers=owner).json()["returns"]) == 3


def test_paid_site_order_returned_at_the_till_balances_the_drawer(client, auth, catalog):
    cashier = auth(UserRole.cashier)
    order = new_order(client, cashier, [line(catalog["coco50"], 2)]).json()
    client.post(
        f"/api/admin/orders/{order['id']}/payment", json={"method": "cash"}, headers=cashier
    )
    deliver(client, cashier, order["id"])
    client.post(
        f"/api/admin/orders/{order['id']}/returns",
        json={
            "items": [{"order_item_id": order["items"][0]["id"], "quantity": 1}],
            "refund_method": "cash",
        },
        headers=cashier,
    )
    m = summary(client, cashier)["mine"]
    assert (m["sales_total"], m["refunds_total"], m["net_total"]) == (200, 100, 100)
    assert (m["online_payments_total"], m["online_refunds_total"]) == (200, 100)


# ---------- The till's discount ----------


def test_till_discount_gives_whole_tenge(client, auth, catalog, db):
    cashier = auth(UserRole.cashier)
    coco50 = catalog["coco50"]
    coco50.retail_price = Decimal("13305")  # −10% = 11 974,5
    db.commit()
    item = {"variant_id": coco50.id, "quantity": 2, "discount_percent": 10}
    q = client.post("/api/admin/store/quote", json={"items": [item]}, headers=cashier).json()
    assert (q["lines"][0]["unit_price"], q["total"]) == (11975, 23950)
    sale = client.post(
        "/api/admin/store/sales",
        json={"items": [item], "expected_total": 23950},
        headers=cashier,
    )
    assert sale.status_code == 201, sale.text
    assert sale.json()["items"][0]["price_applied"] == 11975
    # No discount: the price as it is.
    item = {"variant_id": coco50.id, "quantity": 1}
    q = client.post("/api/admin/store/quote", json={"items": [item]}, headers=cashier).json()
    assert q["total"] == 13305
