"""Promotions by catalog section (with everything under it), the list's switch and «Дублировать».

The catalog's SQL price (sorting, filters) and the quote's price must agree: services/promotions
.covers mirrors deals_for."""

from decimal import Decimal

import pytest

from app.models import Category, CategoryKind, UserRole
from tests.test_orders import CHECKOUT


@pytest.fixture
def tree(db, catalog):
    """Ароматы → Женские → Шипровые (Coco), Ароматы → Мужские (Sauvage)."""
    perfume = Category(name="Ароматы", kind=CategoryKind.perfume)
    women = Category(name="Женские", kind=CategoryKind.perfume, parent=perfume)
    chypre = Category(name="Шипровые", kind=CategoryKind.perfume, parent=women)
    men = Category(name="Мужские", kind=CategoryKind.perfume, parent=perfume)
    db.add_all([perfume, women, chypre, men])
    db.flush()
    catalog["coco"].category_id = chypre.id
    catalog["sauvage"].category_id = men.id
    db.commit()
    return {"perfume": perfume, "women": women, "chypre": chypre, "men": men}


def create(client, h, **fields):
    r = client.post("/api/admin/promotions", json={"title": "Раздел", **fields}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def prices(client, headers=None):
    """name → (the list's min_price from SQL, the product page's prices from deals_for)."""
    listed = client.get("/api/products", params={"sort": "price_asc"}, headers=headers).json()
    out = {}
    for p in listed["items"]:
        if p["min_price"] is None:  # J'adore: no volumes
            continue
        page = client.get(f"/api/products/{p['id']}", headers=headers).json()
        out[p["name"]] = (p["min_price"], [v["price"] for v in page["variants"]])
    return out


def quote(client, variant_id, headers=None):
    r = client.post(
        "/api/cart/quote",
        json={"items": [{"variant_id": variant_id, "quantity": 1}]},
        headers=headers,
    )
    line = r.json()["lines"][0]
    return line["unit_price"], line["promotion_title"]


def test_a_section_covers_its_whole_subtree_in_sql_and_in_the_quote(client, auth, catalog, tree):
    h = auth(UserRole.admin)
    promo = create(
        client, h, title="Женское −20%", discount_percent=20, category_ids=[tree["women"].id]
    )
    assert promo["categories"] == [{"id": tree["women"].id, "name": "Женские"}]
    assert promo["categories_count"] == 1

    # Coco sits two levels down, in «Шипровые»: 100 → 80, 150 → 120. Sauvage is not covered.
    assert prices(client) == {"Coco Mademoiselle": (80, [80, 120]), "Sauvage": (90, [90])}
    assert quote(client, catalog["coco50"].id) == (80, "Женское −20%")
    assert quote(client, catalog["sauvage100"].id) == (90, None)
    # Filters and sorts use the same price.
    assert client.get("/api/products", params={"max_price": 85}).json()["total"] == 1
    on_sale = client.get("/api/products", params={"on_sale": True}).json()["items"]
    assert [p["name"] for p in on_sale] == ["Coco Mademoiselle"]
    covered = client.get("/api/products", params={"promotion_id": promo["id"]}).json()["items"]
    assert [p["name"] for p in covered] == ["Coco Mademoiselle"]
    assert client.get("/api/filters").json()["price_min"] == 80

    # The checkout snapshots it like any promotion.
    order = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": catalog["coco50"].id, "quantity": 1}]},
        headers=auth(),
    ).json()
    assert (order["items"][0]["price_applied"], order["items"][0]["promotion_title"]) == (
        80,
        "Женское −20%",
    )


def test_top_section_middle_and_leaf(client, auth, catalog, tree):
    h = auth(UserRole.admin)
    top = create(client, h, discount_percent=10, category_ids=[tree["perfume"].id])
    # The whole tree: Sauvage 90 → 81, Coco 90 / 135.
    assert prices(client) == {"Sauvage": (81, [81]), "Coco Mademoiselle": (90, [90, 135])}
    assert quote(client, catalog["sauvage100"].id)[0] == 81
    client.patch(f"/api/admin/promotions/{top['id']}", json={"is_active": False}, headers=h)

    leaf = create(client, h, discount_percent=30, category_ids=[tree["chypre"].id])
    assert prices(client) == {"Coco Mademoiselle": (70, [70, 105]), "Sauvage": (90, [90])}
    assert quote(client, catalog["coco100"].id)[0] == 105
    # A wholesale buyer pays the lower of the two: 70 under 80, 105 under 120.
    wholesale = auth(UserRole.wholesale)
    assert prices(client, wholesale)["Coco Mademoiselle"] == (70, [70, 105])
    assert quote(client, catalog["coco50"].id, wholesale)[0] == 70
    # Sauvage's own section gets nothing from the leaf; a section with no product nothing.
    assert leaf["categories_count"] == 1


def test_a_product_in_no_section_and_brand_plus_section(client, auth, catalog, tree, db):
    h = auth(UserRole.admin)
    catalog["coco"].category_id = None
    db.commit()
    create(client, h, discount_percent=20, category_ids=[tree["women"].id])
    assert prices(client)["Coco Mademoiselle"] == (100, [100, 150])
    # Promotions don't add up: the best of a brand's and a section's wins.
    create(
        client,
        h,
        discount_percent=10,
        brand_ids=[catalog["dior"].id],
        category_ids=[tree["men"].id],
    )
    create(client, h, discount_percent=25, category_ids=[tree["men"].id])
    assert prices(client)["Sauvage"] == (68, [68])  # 90 × 0.75 = 67.5 → 68
    assert quote(client, catalog["sauvage100"].id)[0] == Decimal(68)


def test_admin_keeps_sections_for_older_apps_and_checks_them(client, auth, catalog, tree):
    h = auth(UserRole.admin)
    promo = create(client, h, discount_percent=15, category_ids=[tree["women"].id])
    url = f"/api/admin/promotions/{promo['id']}"
    # An older app's form knows nothing of sections: saving it keeps them.
    r = client.put(url, json={"title": "Новое имя", "discount_percent": 15}, headers=h)
    assert r.status_code == 200, r.text
    assert [c["name"] for c in r.json()["categories"]] == ["Женские"]
    # Clearing every scope of a discount is refused, by a new client and an old one alike.
    r = client.put(url, json={"title": "x", "discount_percent": 15, "category_ids": []}, headers=h)
    assert r.status_code == 422 and "разделы" in r.text
    r = client.post("/api/admin/promotions", json={"title": "x", "discount_percent": 5}, headers=h)
    assert r.status_code == 422
    r = client.put(url, json={"title": "x", "category_ids": [999_999]}, headers=h)
    assert r.status_code == 422 and "Раздел не найден" in r.text
    # The whole catalog empties the lists.
    r = client.put(
        url,
        json={
            "title": "x",
            "discount_percent": 15,
            "all_products": True,
            "category_ids": [tree["men"].id],
        },
        headers=h,
    )
    assert r.json()["categories"] == []


def test_switch_and_duplicate(client, auth, catalog, tree):
    h = auth(UserRole.admin)
    promo = create(
        client,
        h,
        title="Зимняя",
        discount_percent=20,
        brand_ids=[catalog["dior"].id],
        product_ids=[catalog["coco"].id],
        category_ids=[tree["women"].id],
        starts_on="2026-12-01",
        ends_on="2027-01-10",
        image_url="/media/promo.jpg",
    )
    url = f"/api/admin/promotions/{promo['id']}"
    r = client.patch(url, json={"is_active": False}, headers=h)
    assert r.status_code == 200 and r.json()["status"] == "off"
    assert r.json()["title"] == "Зимняя" and r.json()["categories_count"] == 1
    assert client.patch(url, json={}, headers=h).status_code == 422
    r = client.patch(url, json={"is_active": True}, headers=h)
    assert r.json()["is_active"] is True

    r = client.post(f"{url}/duplicate", headers=h)
    assert r.status_code == 201, r.text
    copy = r.json()
    assert copy["id"] != promo["id"]
    assert copy["title"] == "Зимняя (копия)"
    assert copy["is_active"] is False and copy["status"] == "off"
    assert (copy["discount_percent"], copy["starts_on"], copy["ends_on"]) == (
        20,
        "2026-12-01",
        "2027-01-10",
    )
    assert copy["image_url"] == "/media/promo.jpg"
    assert [b["name"] for b in copy["brands"]] == ["Dior"]
    assert [p["name"] for p in copy["products"]] == ["Coco Mademoiselle"]
    assert [c["name"] for c in copy["categories"]] == ["Женские"]
    listed = client.get("/api/admin/promotions", headers=h).json()
    assert [p["title"] for p in listed] == ["Зимняя (копия)", "Зимняя"]
    assert client.post("/api/admin/promotions/999999/duplicate", headers=h).status_code == 404
    # The owner's, as all of «Акции».
    assert client.post(f"{url}/duplicate", headers=auth(UserRole.cashier)).status_code == 403
