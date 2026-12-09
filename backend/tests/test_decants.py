"""Decants («распивы»): a variant of a perfume. Customers see one when the shop-wide switch
(PricingSettings.show_decants, on by default) is on, the decant is ticked and it has a price; the
till and the admin panel always see them."""

import pytest
from sqlalchemy import select

from app.models import Brand, OrderItem, PricingSettings, UserRole, item_label, volume_label
from app.services import categories

CHECKOUT = {
    "contact_name": "Анна",
    "contact_phone": "+7 700 123 45 67",
    "delivery_city": "Алматы",
    "delivery_address": "ул. Абая, 1",
}


@pytest.fixture
def perfume(client, auth, db):
    """A perfume with a bottle and a 10 ml decant."""
    h = auth(UserRole.admin)
    tree = categories.load_tree(db)
    brand = Brand(name="Amouage")
    db.add(brand)
    db.commit()
    pid = client.post(
        "/api/admin/products",
        json={
            "brand_id": brand.id,
            "name": "Interlude",
            "category_id": categories.find(tree, "Парфюмерия").id,
            "variants": [
                {"volume_ml": 100, "retail_price": 90000, "stock": 5},
                {"volume_ml": 10, "retail_price": 12000, "stock": 20, "is_decant": True},
            ],
        },
        headers=h,
    ).json()["id"]
    return {"id": pid, "h": h}


def variant_ids(client, pid):
    return {
        (v["volume_ml"], v["is_decant"]): v["id"]
        for v in client.get(f"/api/products/{pid}").json()["variants"]
    }


def show(db, on: bool):
    db.get(PricingSettings, 1).show_decants = on
    db.commit()


def test_labels():
    assert volume_label(10, False, "", True) == "10 мл, распив"
    assert item_label("Interlude", 10, False, "", True) == "Interlude, 10 мл, распив"


def test_the_shop_switch_hides_every_decant(client, db, perfume):
    pid, h = perfume["id"], perfume["h"]
    # The switch is on by default: a ticked, priced decant is seen.
    assert db.get(PricingSettings, 1) is None or db.get(PricingSettings, 1).show_decants is True
    assert set(variant_ids(client, pid)) == {(100, False), (10, True)}
    # Off: the shop sees the bottle only, whatever it is asked for.
    show(db, False)
    assert set(variant_ids(client, pid)) == {(100, False)}
    item = client.get("/api/products", params={"q": "Interlude"}).json()["items"][0]
    assert item["volumes"] == [100] and item["min_price"] == 90000
    # The admin sees both, the flag included.
    admin_product = client.get(f"/api/admin/products/{pid}", headers=h).json()
    assert {(v["volume_ml"], v["is_decant"]) for v in admin_product["variants"]} == {
        (100, False),
        (10, True),
    }
    # And the server refuses a hidden decant even when its id is known.
    decant = next(v["id"] for v in admin_product["variants"] if v["is_decant"])
    r = client.post("/api/cart/quote", json={"items": [{"variant_id": decant, "quantity": 1}]})
    assert r.status_code in (404, 422) or decant in r.json().get("unavailable_variant_ids", [])
    r = client.post(
        "/api/orders", json={**CHECKOUT, "items": [{"variant_id": decant, "quantity": 1}]}
    )
    assert r.status_code in (404, 409, 422)
    assert db.scalar(select(OrderItem)) is None

    # Turned on again: the decant is a variant of the card, but not part of «от» and the volumes.
    r = client.put(
        "/api/admin/settings/pricing",
        json={**client.get("/api/admin/settings/pricing", headers=h).json(), "show_decants": True},
        headers=h,
    )
    assert r.status_code == 200 and r.json()["show_decants"] is True
    ids = variant_ids(client, pid)
    assert set(ids) == {(100, False), (10, True)}
    item = client.get("/api/products", params={"q": "Interlude"}).json()["items"][0]
    assert item["volumes"] == [100] and item["min_price"] == 90000
    r = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": ids[(10, True)], "quantity": 2}]},
    )
    assert r.status_code == 201, r.text
    line = r.json()["items"][0]
    assert (line["volume_ml"], line["is_decant"]) == (10, True)
    assert db.scalar(select(OrderItem)).label == "Interlude, 10 мл, распив"

    # An older client's save of the settings, without the switch, leaves it as it is.
    body = client.get("/api/admin/settings/pricing", headers=h).json()
    del body["show_decants"]
    r = client.put("/api/admin/settings/pricing", json=body, headers=h)
    assert r.json()["show_decants"] is True


def test_decant_rules(client, auth, db, perfume):
    pid, h = perfume["id"], perfume["h"]
    add = lambda **b: client.post(  # noqa: E731
        f"/api/admin/products/{pid}/variants", json={"retail_price": 5000, **b}, headers=h
    )
    # One decant per volume; the same volume as a bottle or a tester is another variant.
    assert add(volume_ml=10, is_decant=True).status_code == 409
    assert add(volume_ml=10).status_code == 201
    assert add(volume_ml=5, is_decant=True).status_code == 201
    assert add(volume_ml=5, is_decant=True, is_tester=True).status_code == 422
    assert add(is_decant=True).status_code == 422
    # Decants belong to perfumes only.
    tree = categories.load_tree(db)
    bag = client.post(
        "/api/admin/products",
        json={
            "brand_id": db.scalar(select(Brand.id)),
            "name": "Сумка",
            "category_id": categories.find(tree, "Аксессуары").id,
        },
        headers=h,
    ).json()["id"]
    r = client.post(
        f"/api/admin/products/{bag}/variants",
        json={"retail_price": 5000, "option": "S", "is_decant": True},
        headers=h,
    )
    assert r.status_code == 422


def test_import_and_export_keep_decants(client, auth, db, perfume):
    from io import BytesIO

    from openpyxl import load_workbook

    h = perfume["h"]
    exported = client.get("/api/admin/products/export", headers=h).content
    rows = list(load_workbook(BytesIO(exported)).active.iter_rows(values_only=True))
    header = list(rows[0])
    assert "Распив" in header
    assert sorted(r[header.index("Распив")] for r in rows[1:]) == ["да", "нет"]
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.xlsx", exported, "application/octet-stream")},
        headers=h,
    )
    back = r.json()
    assert back["errors"] == [] and (back["variants_created"], back["variants_updated"]) == (0, 0)
