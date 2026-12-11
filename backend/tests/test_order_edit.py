"""Changing an order before it is shipped: more units, new volumes, contacts and address."""

from datetime import timedelta
from decimal import Decimal

from app.models import OrderItem, Product, ProductVariant, UserRole
from app.services.promotions import shop_today
from tests.conftest import login, make_user
from tests.test_orders import set_pricing
from tests.test_returns import items_by_volume, online_order
from tests.test_store import journal, stock


def edit(client, headers, order_id, **body):
    return client.patch(f"/api/admin/orders/{order_id}/items", json=body, headers=headers)


def test_admin_raises_a_line_and_adds_a_volume(client, auth, catalog, db):
    h = auth(UserRole.admin)
    make_user(db, "shop@example.com", UserRole.wholesale)
    buyer = login(client, "shop@example.com")
    coco50, coco100 = catalog["coco50"].id, catalog["coco100"].id
    order = online_order(client, buyer, [{"variant_id": coco50, "quantity": 1}])
    line = order["items"][0]

    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": line["id"], "quantity": 3}],
        add=[{"variant_id": coco100, "quantity": 3}],
        reason="клиент докупил",
    )
    assert r.status_code == 200, r.text
    edited = r.json()
    lines = items_by_volume(edited)
    # The raised line keeps its checkout price; the new one is priced for the buyer now:
    # wholesale by role, 120.
    assert (lines[50]["quantity"], lines[50]["original_quantity"]) == (3, 1)
    assert lines[50]["price_applied"] == 80
    new = lines[100]
    assert (new["quantity"], new["original_quantity"]) == (3, 0)
    assert (new["price_applied"], new["list_price"], new["price_tier"]) == (120, 120, "wholesale")
    assert new["brand_name"] == "Chanel" and new["product_name"] == "Coco Mademoiselle"
    assert edited["total_amount"] == 3 * 80 + 3 * 120
    message = edited["events"][-1]["message"]
    assert edited["events"][-1]["kind"] == "edited"
    assert "1 → 3" in message and "добавлено" in message and "клиент докупил" in message

    # Stock is taken as a checkout takes it: 2 of the 3 new units were there, 1 is owed.
    assert stock(db, coco50) == 7
    assert journal(db, coco50) == [("online_order", -1, 9), ("order_edit", -2, 7)]
    assert stock(db, coco100) == -1
    assert journal(db, coco100) == [("order_edit", -3, -1)]
    assert edited["variant_stock"][str(coco100)] == -1
    db.expire_all()
    assert db.get(OrderItem, new["id"]).backordered == 1
    assert db.get(OrderItem, line["id"]).backordered == 0

    # The buyer sees the same order, changed.
    mine = client.get(f"/api/orders/{order['id']}", headers=buyer).json()
    assert mine["total_amount"] == 600
    assert len(mine["items"]) == 2


def test_raising_past_the_stock_is_a_backorder_and_cut_first(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco100 = catalog["coco100"].id  # 2 in stock
    order = online_order(client, auth(), [{"variant_id": coco100, "quantity": 1}])
    item_id = order["items"][0]["id"]
    r = edit(client, h, order["id"], items=[{"order_item_id": item_id, "quantity": 4}])
    assert r.status_code == 200, r.text
    db.expire_all()
    assert db.get(OrderItem, item_id).backordered == 2  # 1 left of 2, 3 more asked
    assert stock(db, coco100) == -2
    # Cutting the line takes the missing units off first.
    edit(client, h, order["id"], items=[{"order_item_id": item_id, "quantity": 3}])
    db.expire_all()
    assert db.get(OrderItem, item_id).backordered == 1
    assert stock(db, coco100) == -1
    # The list shows the order as backordered.
    listed = client.get("/api/admin/orders", headers=h).json()["items"]
    assert listed[0]["has_backorder"] is True


def test_cancelling_after_an_edit_puts_back_what_the_order_holds(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50, coco100, sauvage = (
        catalog["coco50"].id,
        catalog["coco100"].id,
        catalog["sauvage100"].id,
    )
    order = online_order(
        client,
        auth(),
        [{"variant_id": coco50, "quantity": 2}, {"variant_id": coco100, "quantity": 1}],
    )
    lines = items_by_volume(order)
    r = edit(
        client,
        h,
        order["id"],
        items=[
            {"order_item_id": lines[50]["id"], "quantity": 5},
            {"order_item_id": lines[100]["id"], "quantity": 0},
        ],
        add=[{"variant_id": sauvage, "quantity": 2}],
    )
    assert r.status_code == 200, r.text
    assert (stock(db, coco50), stock(db, coco100), stock(db, sauvage)) == (5, 2, -2)
    r = client.patch(f"/api/admin/orders/{order['id']}", json={"status": "cancelled"}, headers=h)
    assert r.status_code == 200, r.text
    # Everything back as before the order: 10, 2 and 0.
    assert (stock(db, coco50), stock(db, coco100), stock(db, sauvage)) == (10, 2, 0)
    assert journal(db, sauvage) == [("order_edit", -2, -2), ("order_cancel", 2, 0)]


def test_a_new_line_takes_todays_promotion_for_retail_but_not_a_worse_one(
    client, auth, catalog, db
):
    h = auth(UserRole.admin)
    today = shop_today(db)
    r = client.post(
        "/api/admin/promotions",
        json={
            "title": "Dior −10%",
            "discount_percent": 10,
            "brand_ids": [catalog["dior"].id],
            "ends_on": (today + timedelta(days=3)).isoformat(),
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    sauvage = catalog["sauvage100"].id
    # A guest's order: retail, so 90 − 10% = 81.
    guest = online_order(client, {}, [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    added = edit(client, h, guest["id"], add=[{"variant_id": sauvage, "quantity": 1}]).json()
    line = items_by_volume(added)[100]
    assert (line["price_applied"], line["list_price"]) == (81, 90)
    assert line["promotion_title"] == "Dior −10%"
    assert line["discount_percent"] == 10
    assert added["total_amount"] == 100 + 81
    # A wholesale buyer pays 75 by role: the promotion's 81 doesn't beat it.
    make_user(db, "shop@example.com", UserRole.wholesale)
    buyer = login(client, "shop@example.com")
    order = online_order(client, buyer, [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    added = edit(client, h, order["id"], add=[{"variant_id": sauvage, "quantity": 1}]).json()
    line = items_by_volume(added)[100]
    assert (line["price_applied"], line["promotion_title"]) == (75, None)


def test_a_new_line_follows_the_order_total_threshold_of_the_whole_order(client, auth, catalog, db):
    h = auth(UserRole.admin)
    set_pricing(db, wholesale_min_order_amount=Decimal(500))
    make_user(db, "shop@example.com", UserRole.wholesale)
    buyer = login(client, "shop@example.com")
    order = online_order(client, buyer, [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    # 80 at wholesale is under 500: retail.
    assert order["items"][0]["price_applied"] == 100
    added = edit(
        client, h, order["id"], add=[{"variant_id": catalog["coco100"].id, "quantity": 5}]
    ).json()
    lines = items_by_volume(added)
    # The whole order now reaches 500 at wholesale prices: the new line is wholesale; the line
    # bought at checkout keeps its price.
    assert lines[100]["price_applied"] == 120 and lines[100]["price_tier"] == "wholesale"
    assert lines[50]["price_applied"] == 100
    assert added["total_amount"] == 100 + 5 * 120


def test_what_an_edit_refuses(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50 = catalog["coco50"].id
    order = online_order(client, auth(), [{"variant_id": coco50, "quantity": 1}])
    item_id = order["items"][0]["id"]

    # A volume already in the order: change its line instead.
    r = edit(client, h, order["id"], add=[{"variant_id": coco50, "quantity": 1}])
    assert r.status_code == 409 and "уже есть в заказе" in r.text
    # Unknown or not for sale (a hidden product's volume).
    hidden = ProductVariant(product=db.get(Product, catalog["hidden"].id), volume_ml=30)
    hidden.retail_price = Decimal(50)
    db.add(hidden)
    db.commit()
    for vid in (hidden.id, 999_999):
        r = edit(client, h, order["id"], add=[{"variant_id": vid, "quantity": 1}])
        assert r.status_code == 409, r.text
        assert r.json()["detail"]["variant_ids"] == [vid]
    # The same volume twice, nothing at all, a quantity below 1.
    twice = [{"variant_id": catalog["coco100"].id, "quantity": 1}] * 2
    assert edit(client, h, order["id"], add=twice).status_code == 422
    assert edit(client, h, order["id"]).status_code == 422
    zero = [{"variant_id": catalog["coco100"].id, "quantity": 0}]
    assert edit(client, h, order["id"], add=zero).status_code == 422
    # Removing every line while adding one is a change, not a cancel.
    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": item_id, "quantity": 0}],
        add=[{"variant_id": catalog["coco100"].id, "quantity": 1}],
    )
    assert r.status_code == 200, r.text
    assert r.json()["total_amount"] == 150
    # A volume hidden since can't be raised, only lowered.
    v = db.get(ProductVariant, catalog["coco100"].id)
    v.is_active = False
    db.commit()
    line = items_by_volume(r.json())[100]
    r = edit(client, h, order["id"], items=[{"order_item_id": line["id"], "quantity": 2}])
    assert r.status_code == 409 and "не продаётся" in r.text
    # Nothing changes after shipping.
    client.patch(f"/api/admin/orders/{order['id']}", json={"status": "shipped"}, headers=h)
    r = edit(client, h, order["id"], add=[{"variant_id": catalog["sauvage100"].id, "quantity": 1}])
    assert r.status_code == 409


def test_staff_with_the_orders_area_edit_but_not_customers(client, auth, catalog):
    order = online_order(client, auth(), [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    body = {"add": [{"variant_id": catalog["coco100"].id, "quantity": 1}]}
    url = f"/api/admin/orders/{order['id']}/items"
    assert client.patch(url, json=body, headers=auth()).status_code == 403
    assert client.patch(url, json=body, headers=auth(UserRole.cashier)).status_code == 200


def test_manager_fixes_contacts_and_address(client, auth, catalog):
    h = auth(UserRole.admin)
    order = online_order(client, auth(), [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    url = f"/api/admin/orders/{order['id']}"
    r = client.patch(
        url,
        json={
            "contact_name": " Анна Петрова ",
            "contact_phone": "+7 701 000 00 00",
            "delivery_address": "ул. Абая, 10, кв. 5",
            "delivery_city": "Алматы",  # as it was: not a change
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    out = r.json()
    assert (out["contact_name"], out["contact_phone"]) == ("Анна Петрова", "+7 701 000 00 00")
    assert out["delivery_address"] == "ул. Абая, 10, кв. 5"
    event = out["events"][-1]
    assert event["kind"] == "edited"
    assert "имя: Анна Петрова" in event["message"] and "город" not in event["message"]
    # Nothing new: no history line.
    again = client.patch(url, json={"contact_name": "Анна Петрова"}, headers=h).json()
    assert len(again["events"]) == len(out["events"])
    # An older client sends only the status or the note: the contacts stay.
    client.patch(url, json={"admin_note": "позвонить"}, headers=h)
    assert client.get(url, headers=h).json()["contact_name"] == "Анна Петрова"

    # The address, with «Отправлен» in the same request, still counts; after that it is late.
    r = client.patch(url, json={"delivery_address": "Достык, 5", "status": "shipped"}, headers=h)
    assert r.status_code == 200 and r.json()["delivery_address"] == "Достык, 5"
    r = client.patch(url, json={"delivery_address": "Другой адрес"}, headers=h)
    assert r.status_code == 409
    # The phone may still be fixed.
    assert client.patch(url, json={"contact_phone": "+7 702"}, headers=h).status_code == 200
    client.patch(url, json={"status": "cancelled"}, headers=h)
    assert client.patch(url, json={"contact_name": "Кто-то"}, headers=h).status_code == 409


def test_swapping_into_a_volume_already_in_the_order_raises_that_line(client, auth, catalog, db):
    """«Другой объём» onto a volume the order already holds: the panels send the moved units as
    a raise of that line; the server refuses the volume as a new line, naming the product."""
    h = auth(UserRole.admin)
    coco50, coco100 = catalog["coco50"].id, catalog["coco100"].id
    order = online_order(
        client,
        auth(),
        [{"variant_id": coco50, "quantity": 2}, {"variant_id": coco100, "quantity": 1}],
    )
    lines = items_by_volume(order)
    # What a swap of 50 ml → 100 ml used to send: the 50 ml line out, 100 ml as a new line.
    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": lines[50]["id"], "quantity": 0}],
        add=[{"variant_id": coco100, "quantity": 2}],
    )
    assert r.status_code == 409
    assert "Coco Mademoiselle, 100 мл" in r.text and "уже есть в заказе" in r.text
    # Nothing was dropped.
    assert client.get(f"/api/admin/orders/{order['id']}", headers=h).json()["total_amount"] == 350
    # What the panels send now: the units move onto the 100 ml line.
    r = edit(
        client,
        h,
        order["id"],
        items=[
            {"order_item_id": lines[50]["id"], "quantity": 0},
            {"order_item_id": lines[100]["id"], "quantity": 3},
        ],
    )
    assert r.status_code == 200, r.text
    after = items_by_volume(r.json())
    assert (after[50]["quantity"], after[100]["quantity"]) == (0, 3)
    assert r.json()["total_amount"] == 450


def test_a_line_holds_at_most_ten_thousand(client, auth, catalog):
    h = auth(UserRole.admin)
    order = online_order(client, auth(), [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    item_id = order["items"][0]["id"]
    for qty in (10_001, 3_000_000_000):
        r = edit(client, h, order["id"], items=[{"order_item_id": item_id, "quantity": qty}])
        assert r.status_code == 422, r.text
    r = edit(client, h, order["id"], items=[{"order_item_id": item_id, "quantity": 10_000}])
    assert r.status_code == 200, r.text


def test_adding_back_a_removed_volume_brings_back_its_line_and_price(client, auth, catalog, db):
    h = auth(UserRole.admin)
    coco50, coco100 = catalog["coco50"], catalog["coco100"]
    order = online_order(
        client,
        auth(),
        [{"variant_id": coco50.id, "quantity": 2}, {"variant_id": coco100.id, "quantity": 1}],
    )
    line50 = items_by_volume(order)[50]["id"]
    r = edit(client, h, order["id"], items=[{"order_item_id": line50, "quantity": 0}])
    assert r.status_code == 200, r.text
    # The price has gone up since checkout.
    coco50.retail_price = Decimal(130)
    db.commit()

    r = edit(client, h, order["id"], add=[{"variant_id": coco50.id, "quantity": 3}])
    assert r.status_code == 200, r.text
    out = r.json()
    assert len(out["items"]) == 2
    back = items_by_volume(out)[50]
    assert (back["id"], back["quantity"], back["price_applied"]) == (line50, 3, 100)
    assert out["total_amount"] == 3 * 100 + 150
    assert stock(db, coco50.id) == 7

    # In one edit: taken out and added back is the same line again.
    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": line50, "quantity": 0}],
        add=[{"variant_id": coco50.id, "quantity": 1}],
    )
    assert r.status_code == 200, r.text
    assert [(i["id"], i["quantity"]) for i in r.json()["items"] if i["volume_ml"] == 50] == [
        (line50, 1)
    ]


def test_a_removed_line_is_not_raised_next_to_another_line_of_its_volume(client, auth, catalog, db):
    """Orders edited before lines were brought back may hold a removed line and a newer line of
    the same volume: raising the removed one again would make two lines of one volume."""
    h = auth(UserRole.admin)
    coco50, coco100 = catalog["coco50"].id, catalog["coco100"].id
    order = online_order(
        client,
        auth(),
        [{"variant_id": coco50, "quantity": 1}, {"variant_id": coco100, "quantity": 1}],
    )
    old = items_by_volume(order)[50]["id"]
    edit(client, h, order["id"], items=[{"order_item_id": old, "quantity": 0}])
    # A newer line of the same volume, as an earlier edit made it.
    db.expire_all()
    was = db.get(OrderItem, old)
    newer = OrderItem(
        order_id=was.order_id,
        variant_id=was.variant_id,
        quantity=1,
        original_quantity=0,
        list_price=was.list_price,
        discount_percent=0,
        price_applied=was.price_applied,
        price_tier=was.price_tier,
        brand_name=was.brand_name,
        product_name=was.product_name,
        product_id=was.product_id,
        volume_ml=was.volume_ml,
    )
    db.add(newer)
    db.commit()

    r = edit(client, h, order["id"], items=[{"order_item_id": old, "quantity": 2}])
    assert r.status_code == 409 and "другой строкой" in r.text
    # Adding the volume is a change of the newer line, which holds it.
    r = edit(client, h, order["id"], add=[{"variant_id": coco50, "quantity": 1}])
    assert r.status_code == 409 and "уже есть в заказе" in r.text
    # Moving the units from the newer line back to the old one is fine.
    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": newer.id, "quantity": 0}, {"order_item_id": old, "quantity": 1}],
    )
    assert r.status_code == 200, r.text


def test_a_volume_not_for_sale_is_named_in_the_refusal(client, auth, catalog, db):
    h = auth(UserRole.admin)
    order = online_order(client, auth(), [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    hidden = ProductVariant(product=db.get(Product, catalog["hidden"].id), volume_ml=30)
    hidden.retail_price = Decimal(50)
    db.add(hidden)
    db.commit()
    r = edit(client, h, order["id"], add=[{"variant_id": hidden.id, "quantity": 1}])
    assert r.status_code == 409
    assert r.json()["detail"]["message"] == "Больше не продаются: Dior Hidden, 30 мл"


def test_a_dry_run_shows_the_edit_without_keeping_it(client, auth, catalog, db):
    """The edit panel's preview: prices of the new lines, backorders and the total, as the save
    would make them; stock, lines and history stay as they were."""
    h = auth(UserRole.admin)
    make_user(db, "shop@example.com", UserRole.wholesale)
    buyer = login(client, "shop@example.com")
    coco50, coco100 = catalog["coco50"].id, catalog["coco100"].id  # 10 and 2 in stock
    order = online_order(client, buyer, [{"variant_id": coco50, "quantity": 1}])
    line = order["items"][0]
    before = client.get(f"/api/admin/orders/{order['id']}", headers=h).json()

    r = edit(
        client,
        h,
        order["id"],
        items=[{"order_item_id": line["id"], "quantity": 2}],
        add=[{"variant_id": coco100, "quantity": 3}],
        dry_run=True,
    )
    assert r.status_code == 200, r.text
    preview = r.json()
    lines = items_by_volume(preview)
    assert (lines[50]["quantity"], lines[50]["price_applied"]) == (2, 80)
    assert (lines[100]["quantity"], lines[100]["price_applied"]) == (3, 120)
    assert lines[100]["backordered"] == 1
    assert preview["total_amount"] == 2 * 80 + 3 * 120

    assert client.get(f"/api/admin/orders/{order['id']}", headers=h).json() == before
    assert stock(db, coco100) == 2 and journal(db, coco100) == []
    assert stock(db, coco50) == 9
    # A refusal is the same as the save's.
    r = edit(client, h, order["id"], add=[{"variant_id": coco50, "quantity": 1}], dry_run=True)
    assert r.status_code == 409


def test_contacts_typed_with_spaces_at_checkout_are_not_changed_by_the_same_text(
    client, auth, catalog, db
):
    from app.models import Order

    h = auth(UserRole.admin)
    order = online_order(client, auth(), [{"variant_id": catalog["coco50"].id, "quantity": 1}])
    db.get(Order, order["id"]).delivery_address = "ул. Абая, 10 \n"
    db.commit()
    url = f"/api/admin/orders/{order['id']}"
    before = len(client.get(url, headers=h).json()["events"])
    r = client.patch(url, json={"delivery_address": "ул. Абая, 10"}, headers=h)
    assert r.status_code == 200, r.text
    assert len(r.json()["events"]) == before
