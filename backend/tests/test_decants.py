"""Decants («распивы»): a variant of a perfume. Customers see one when the shop-wide switch
(PricingSettings.show_decants, on by default) is on, the decant is ticked and it has a price; the
till and the admin panel always see them."""

import pytest
from sqlalchemy import select

from app.models import Brand, OrderItem, PricingSettings, UserRole, item_label, volume_label
from app.services import categories, decant_images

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
        (3, True),  # the 3 and 5 ml decants a new perfume gets at once
        (5, True),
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
    assert add(volume_ml=7, is_decant=True).status_code == 201
    assert add(volume_ml=7, is_decant=True, is_tester=True).status_code == 422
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
    assert sorted(r[header.index("Распив")] for r in rows[1:]) == ["да", "да", "да", "нет"]
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.xlsx", exported, "application/octet-stream")},
        headers=h,
    )
    back = r.json()
    assert back["errors"] == [] and (back["variants_created"], back["variants_updated"]) == (0, 0)


def _make(client, db, h, name, section, variants):
    tree = categories.load_tree(db)
    brand = db.scalar(select(Brand).where(Brand.name == "Amouage")) or Brand(name="Amouage")
    db.add(brand)
    db.commit()
    r = client.post(
        "/api/admin/products",
        json={
            "brand_id": brand.id,
            "name": name,
            "category_id": categories.find(tree, section).id,
            "variants": variants,
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_a_new_perfume_gets_its_decants_at_once(client, auth, db):
    h = auth(UserRole.admin)
    made = _make(
        client,
        db,
        h,
        "Reflection",
        "Парфюмерия",
        [{"volume_ml": 100, "stock": 0, "retail_price": 80000}],
    )
    decants = sorted(
        (v["volume_ml"], v["retail_price"], v["is_active"])
        for v in made["variants"]
        if v["is_decant"]
    )
    assert decants == [(3, 0, False), (5, 0, False), (10, 0, False)]
    # Customers see none of them: hidden and unpriced.
    public = client.get(f"/api/products/{made['id']}").json()
    assert [v["volume_ml"] for v in public["variants"]] == [100]


def test_a_decant_given_at_creation_is_not_doubled(client, auth, db):
    h = auth(UserRole.admin)
    made = _make(
        client,
        db,
        h,
        "Epic",
        "Парфюмерия",
        [
            {"volume_ml": 100, "stock": 0, "retail_price": 80000},
            {"volume_ml": 5, "stock": 0, "retail_price": 9000, "is_decant": True},
        ],
    )
    decants = sorted(
        (v["volume_ml"], v["retail_price"]) for v in made["variants"] if v["is_decant"]
    )
    assert decants == [(3, 0), (5, 9000), (10, 0)]


def test_cosmetics_get_no_decants(client, auth, db):
    h = auth(UserRole.admin)
    made = _make(
        client, db, h, "Lip balm", "Макияж", [{"volume_ml": 10, "stock": 0, "retail_price": 3000}]
    )
    assert not [v for v in made["variants"] if v["is_decant"]]


def test_new_decants_start_with_the_generic_picture(client, auth, db):
    h = auth(UserRole.admin)
    made = _make(
        client,
        db,
        h,
        "Beach Hut",
        "Парфюмерия",
        [{"volume_ml": 100, "stock": 0, "retail_price": 70000}],
    )
    photos = {v["volume_ml"]: v["photo_url"] for v in made["variants"] if v["is_decant"]}
    assert photos == {3: "/decants/3.webp", 5: "/decants/5.webp", 10: "/decants/10.webp"}
    # attach-decant-images agrees: nothing to change on them.
    plans = decant_images.plan(db)
    assert plans and {p.action for p in plans} == {"unchanged"}


def test_a_decant_picture_is_not_the_products_photo(client, auth, db):
    h = auth(UserRole.admin)
    made = _make(
        client,
        db,
        h,
        "Delina",
        "Парфюмерия",
        [{"volume_ml": 75, "stock": 0, "retail_price": 95000}],
    )
    # «Без фото» still finds it: the atomizers on its decants are no photo of the perfume.
    found = client.get(
        "/api/admin/products", params={"no_photo": True, "q": "Delina"}, headers=h
    ).json()
    assert [p["id"] for p in found["items"]] == [made["id"]]
    # Priced and shown, a decant doesn't become the product's picture on the shop either.
    decant = next(v for v in made["variants"] if v["is_decant"] and v["volume_ml"] == 5)
    r = client.patch(
        f"/api/admin/variants/{decant['id']}",
        json={"retail_price": 9000, "is_active": True},
        headers=h,
    )
    assert r.status_code == 200, r.text
    item = client.get("/api/products", params={"q": "Delina"}).json()["items"][0]
    assert item["image_url"] is None


def _only_decants(client, db, h, name="Ombre Nomade", price=8000):
    # A decant without a price can't be ticked «on the site» (the admin refuses it).
    """A perfume the shop sells only poured: its bottle hidden, a 5 ml decant on sale."""
    tree = categories.load_tree(db)
    brand = db.scalar(select(Brand).where(Brand.name == "Louis Vuitton"))
    if brand is None:
        brand = Brand(name="Louis Vuitton")
        db.add(brand)
        db.commit()
    return client.post(
        "/api/admin/products",
        json={
            "brand_id": brand.id,
            "name": name,
            "category_id": categories.find(tree, "Парфюмерия").id,
            "variants": [
                {"volume_ml": 100, "retail_price": 250000, "stock": 0, "is_active": False},
                {
                    "volume_ml": 5,
                    "retail_price": price,
                    "stock": 3,
                    "is_decant": True,
                    "is_active": price > 0,
                },
            ],
        },
        headers=h,
    ).json()["id"]


def test_a_perfume_sold_only_in_decants_has_the_decants_price(client, db, perfume):
    """Not «Цена по запросу»: the card and the page show «от» its cheapest decant."""
    h = perfume["h"]
    pid = _only_decants(client, db, h)
    item = client.get("/api/products", params={"q": "Ombre"}).json()["items"][0]
    assert item["min_price"] == 8000 and item["volumes"] == []
    assert item["decant"] == {"volume_ml": 5, "price": 8000, "sizes": [5]}
    assert client.get(f"/api/products/{pid}").json()["min_price"] == 8000
    # The bottle's price still wins over a decant's when the bottle is on sale.
    other = client.get("/api/products", params={"q": "Interlude"}).json()["items"][0]
    assert other["min_price"] == 90000
    assert other["decant"] == {"volume_ml": 10, "price": 12000, "sizes": [10]}
    # Sorting by price, the decant-only perfume is priced, not last.
    by_price = client.get("/api/products", params={"sort": "price_asc"}).json()["items"]
    assert [p["id"] for p in by_price][:2] == [pid, perfume["id"]]
    for sort in ("name", "new"):  # the other orders price the page on their own
        found = client.get("/api/products", params={"sort": sort, "q": "Ombre"}).json()
        assert found["items"][0]["min_price"] == 8000
    # The price filter finds it by its decant; a bottle's product only by its bottle.
    cheap = client.get("/api/products", params={"max_price": 10000}).json()["items"]
    assert [p["id"] for p in cheap] == [pid]
    # The shop hides decants: no price again, and no offer.
    show(db, False)
    item = client.get("/api/products", params={"q": "Ombre"}).json()["items"][0]
    assert item["min_price"] is None and item["decant"] is None


def test_the_decants_filter(client, auth, db, perfume):
    """«Распивы»: the products with a decant on sale, like «Тестеры» for testers."""
    h = perfume["h"]
    only = _only_decants(client, db, h)
    unpriced = _only_decants(client, db, h, name="Imagination", price=0)  # hidden until priced
    found = client.get("/api/products", params={"decant": "true"}).json()
    assert {p["id"] for p in found["items"]} == {perfume["id"], only}
    assert unpriced not in {p["id"] for p in found["items"]}
    assert all(p["decant"] for p in found["items"])
    show(db, False)
    assert client.get("/api/products", params={"decant": "true"}).json()["total"] == 0
