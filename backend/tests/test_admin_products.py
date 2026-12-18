"""The products list's tools for the owner: «Не продаётся на сайте» (filter, reason, overview
tile), sorting and the gender / type filters, bulk actions, decant prices from the bottle (one
product and many), a suggestion's photo for an existing product, and merging brands."""

import io
import threading
from decimal import Decimal

import pytest
from PIL import Image
from sqlalchemy import delete, select, update

from app.config import get_settings
from app.db import SessionLocal
from app.models import (
    Brand,
    PriceChange,
    Product,
    ProductVariant,
    Promotion,
    UserRole,
)
from app.services import categories, decants, fragrance_source
from app.services.settings import get_pricing_settings
from app.services.suppliers import round_up


def _perfume_section(db) -> int:
    return categories.find(categories.load_tree(db), "Парфюмерия").id


def make(client, h, db, brand: str, name: str, variants, **fields) -> dict:
    """A perfume made through the API: it gets its 3 / 5 / 10 ml decants, hidden and empty."""
    b = db.scalar(select(Brand).where(Brand.name == brand))
    if b is None:
        b = Brand(name=brand)
        db.add(b)
        db.commit()
    r = client.post(
        "/api/admin/products",
        json={
            "brand_id": b.id,
            "name": name,
            "category_id": _perfume_section(db),
            "variants": variants,
            **fields,
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()


def show_decants(db, on: bool):
    get_pricing_settings(db).show_decants = on
    db.commit()


@pytest.fixture
def h(auth):
    return auth(UserRole.admin)


# ---------- «Не продаётся на сайте» ----------


def test_not_sold_reasons_filter_and_tile(client, db, h):
    on_sale = make(
        client, h, db, "Amouage", "Interlude", [{"volume_ml": 100, "retail_price": 90000}]
    )
    hidden = make(
        client,
        h,
        db,
        "Amouage",
        "Memoir",
        [{"volume_ml": 100, "retail_price": 90000}],
        is_active=False,
    )
    empty = make(client, h, db, "Amouage", "Epic", [])
    volumes_hidden = make(
        client,
        h,
        db,
        "Amouage",
        "Jubilation",
        [{"volume_ml": 100, "retail_price": 90000, "is_active": False}],
    )
    decant_only = make(
        client,
        h,
        db,
        "Amouage",
        "Reflection",
        [{"volume_ml": 10, "retail_price": 9000, "is_decant": True}],
    )
    r = client.get("/api/admin/products", params={"page_size": 200}, headers=h).json()
    reasons = {p["id"]: p["not_sold_reason"] for p in r["items"]}
    assert reasons[on_sale["id"]] is None
    assert reasons[hidden["id"]] == "скрыт"
    # Only the empty decants every new perfume gets: nothing has a price yet.
    assert reasons[empty["id"]] == "нет цены"
    assert reasons[volumes_hidden["id"]] == "все объёмы скрыты"
    assert reasons[decant_only["id"]] is None
    # The card says it too.
    one = client.get(f"/api/admin/products/{hidden['id']}", headers=h).json()
    assert one["not_sold_reason"] == "скрыт"

    # Switched on for the site yet not on sale; a hidden product is «Скрытые», not here.
    listed = client.get("/api/admin/products", params={"not_sold": True}, headers=h).json()
    assert {p["id"] for p in listed["items"]} == {empty["id"], volumes_hidden["id"]}
    assert client.get("/api/admin/stats", headers=h).json()["products_not_sold"] == 2
    # The public sitemap agrees with the filter.
    sitemap = {p["id"] for p in client.get("/api/sitemap").json()["products"]}
    assert sitemap == {on_sale["id"], decant_only["id"]}

    # The shop's switch off: a product sold only in decants is not on sale either.
    show_decants(db, False)
    listed = client.get("/api/admin/products", params={"not_sold": True}, headers=h).json()
    assert decant_only["id"] in {p["id"] for p in listed["items"]}
    one = client.get(f"/api/admin/products/{decant_only['id']}", headers=h).json()
    assert one["not_sold_reason"] == "распивы выключены"
    assert client.get("/api/admin/stats", headers=h).json()["products_not_sold"] == 3


def test_not_sold_reason_without_any_volume_or_price(db):
    p = Product(name="X", is_active=True)
    assert decants.not_sold_reason(p, True) == "нет цены"
    p.variants = [ProductVariant(volume_ml=50, retail_price=0, is_active=False)]
    assert decants.not_sold_reason(p, True) == "нет цены"
    p.variants[0].retail_price = Decimal(100)
    assert decants.not_sold_reason(p, True) == "все объёмы скрыты"
    p.variants[0].is_active = True
    assert decants.not_sold_reason(p, True) is None
    # Shown at 0 ₸: not on sale, and said so.
    p.variants[0].retail_price = Decimal(0)
    assert decants.not_sold_reason(p, True) == "цена 0"
    # Only the empty decants a new card gets: «нет цены».
    p.variants = [
        ProductVariant(volume_ml=ml, retail_price=0, is_active=False, is_decant=True)
        for ml in (3, 5, 10)
    ]
    assert decants.not_sold_reason(p, True) == "нет цены"


def test_a_volume_shown_at_zero_is_not_sold(client, db, h):
    p = make(client, h, db, "Amouage", "Interlude", [{"volume_ml": 100, "retail_price": 90000}])
    db.execute(
        update(ProductVariant)
        .where(ProductVariant.product_id == p["id"], ~ProductVariant.is_decant)
        .values(retail_price=0)
    )
    db.commit()
    one = client.get(f"/api/admin/products/{p['id']}", headers=h).json()
    assert one["not_sold_reason"] == "цена 0"
    listed = client.get("/api/admin/products", params={"not_sold": True}, headers=h).json()
    assert [x["id"] for x in listed["items"]] == [p["id"]]
    assert client.get("/api/admin/stats", headers=h).json()["products_not_sold"] == 1
    r = client.post(
        "/api/admin/products/bulk", json={"ids": [p["id"]], "action": "show"}, headers=h
    )
    assert r.json()["not_sold"] == 1


# ---------- Sorting and filters ----------


def test_sort_and_gender_type_filters(client, db, h):
    a = make(
        client,
        h,
        db,
        "Byredo",
        "Gypsy Water",
        [{"volume_ml": 100, "retail_price": 50000, "stock": 1}],
        gender="unisex",
        type="EDP",
    )
    b = make(
        client,
        h,
        db,
        "Atelier",
        "Orange",
        [{"volume_ml": 100, "retail_price": 20000, "stock": 9}],
        gender="male",
        type="EDT",
    )
    c = make(client, h, db, "Creed", "Aventus", [], gender="male", type="edp")

    def ids(**params):
        r = client.get("/api/admin/products", params=params, headers=h)
        assert r.status_code == 200, r.text
        return [p["id"] for p in r.json()["items"]]

    assert ids() == [b["id"], a["id"], c["id"]]  # by brand by default
    assert ids(sort="new") == [c["id"], b["id"], a["id"]]
    assert ids(sort="price_asc") == [b["id"], a["id"], c["id"]]
    assert ids(sort="price_desc") == [a["id"], b["id"], c["id"]]  # no price: last either way
    assert ids(sort="stock_desc") == [b["id"], a["id"], c["id"]]
    assert ids(sort="stock_asc") == [c["id"], a["id"], b["id"]]
    client.patch(f"/api/admin/products/{a['id']}", json={"name": "Gypsy Water 2"}, headers=h)
    assert ids(sort="updated")[0] == a["id"]
    # A volume's price moves its product up too.
    bv = b["variants"][0]
    r = client.patch(f"/api/admin/variants/{bv['id']}", json={"retail_price": 21000}, headers=h)
    assert r.status_code == 200, r.text
    assert ids(sort="updated")[0] == b["id"]
    assert client.get("/api/admin/products", params={"sort": "x"}, headers=h).status_code == 422
    assert ids(gender="male") == [b["id"], c["id"]]
    assert ids(type="EDP") == [a["id"], c["id"]]
    assert ids(type="edt", gender="male") == [b["id"]]


# ---------- Bulk actions ----------


def test_bulk_actions(client, db, h, auth):
    a = make(client, h, db, "Byredo", "Gypsy Water", [{"volume_ml": 100, "retail_price": 50000}])
    b = make(client, h, db, "Byredo", "Bal d'Afrique", [], is_active=False)
    ids = [a["id"], b["id"]]

    def post(**body):
        return client.post("/api/admin/products/bulk", json={"ids": ids, **body}, headers=h)

    r = post(action="hide")
    assert r.status_code == 200 and r.json() == {"updated": 1, "not_sold": 0}
    r = post(action="show")
    # Shown, but «Bal d'Afrique» has no price: customers still can't buy it.
    assert r.json() == {"updated": 2, "not_sold": 1}
    assert all(db.get(Product, i).is_active for i in ids)

    section = categories.find(categories.load_tree(db), "Парфюмерия")
    assert post(action="category", value=section.id).json()["updated"] == 0
    assert post(action="category", value=99999).status_code == 422
    assert post(action="category").status_code == 422

    assert post(action="gender", value="female").json()["updated"] == 2
    db.expire_all()
    assert {db.get(Product, i).gender.value for i in ids} == {"female"}
    assert post(action="gender", value=None).json()["updated"] == 2
    assert post(action="gender", value="robot").status_code == 422

    assert post(action="is_new", value=True).json()["updated"] == 2
    db.expire_all()
    assert all(db.get(Product, i).new_at is not None for i in ids)
    assert post(action="is_new").status_code == 422
    assert post(action="is_new", value=False).json()["updated"] == 2

    # One unknown id: nothing changes.
    r = client.post(
        "/api/admin/products/bulk", json={"ids": [a["id"], 99999], "action": "hide"}, headers=h
    )
    assert r.status_code == 404 and "99999" in r.json()["detail"]
    db.expire_all()
    assert db.get(Product, a["id"]).is_active
    assert (
        client.post(
            "/api/admin/products/bulk",
            json={"ids": list(range(1, 502)), "action": "hide"},
            headers=h,
        ).status_code
        == 422
    )
    # The owner's only.
    cashier = auth(UserRole.cashier)
    assert (
        client.post(
            "/api/admin/products/bulk", json={"ids": ids, "action": "hide"}, headers=cashier
        ).status_code
        == 403
    )


# ---------- Decant prices ----------


def test_round_up_like_supplier_prices():
    assert round_up(Decimal("4521")) == Decimal(4530)
    assert round_up(Decimal("4990.4")) == Decimal(4990)
    assert round_up(Decimal("4995")) == Decimal(5000)
    assert round_up(Decimal("5001")) == Decimal(5100)
    assert round_up(Decimal("12000")) == Decimal(12000)


def decant_prices(client, pid, h):
    p = client.get(f"/api/admin/products/{pid}", headers=h).json()
    return {
        v["volume_ml"]: (v["retail_price"], v["is_active"]) for v in p["variants"] if v["is_decant"]
    }


def test_decant_prices_of_one_product(client, db, h):
    p = make(
        client,
        h,
        db,
        "Amouage",
        "Interlude",
        [
            {"volume_ml": 50, "retail_price": 60000},
            {"volume_ml": 100, "retail_price": 90000},
            {"volume_ml": 100, "retail_price": 200000, "is_tester": True},
        ],
    )
    url = f"/api/admin/products/{p['id']}/decant-prices"
    # From the largest bottle (not the tester): 900 ₸ per ml × 1.5 = 1 350 ₸.
    r = client.post(url, json={"multiplier": 1.5}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["changed"] == 3 and r.json()["show_decants"] is True
    assert decant_prices(client, p["id"], h) == {
        3: (4050, False),
        5: (6800, False),
        10: (13500, False),
    }
    # «₸ за мл» typed, and shown in the same go.
    r = client.post(url, json={"per_ml": 1234, "show": True}, headers=h)
    assert decant_prices(client, p["id"], h) == {
        3: (3710, True),
        5: (6200, True),
        10: (12400, True),
    }
    assert r.json()["product"]["not_sold_reason"] is None
    # By size: only the sizes given change.
    r = client.post(url, json={"prices": {"3": 5000}}, headers=h)
    assert r.status_code == 200 and r.json()["changed"] == 1
    assert decant_prices(client, p["id"], h)[3] == (5000, True)
    sources = set(db.scalars(select(PriceChange.source)))
    assert sources == {"Цены распивов"}

    assert client.post(url, json={"prices": {"7": 5000}}, headers=h).status_code == 422
    assert client.post(url, json={"prices": {"3": 0}}, headers=h).status_code == 422
    assert client.post(url, json={}, headers=h).status_code == 422
    assert client.post(url, json={"per_ml": 10, "multiplier": 2}, headers=h).status_code == 422

    # A wholesale price above the new retail one is refused, nothing is written.
    v3 = next(
        v
        for v in client.get(f"/api/admin/products/{p['id']}", headers=h).json()["variants"]
        if v["is_decant"] and v["volume_ml"] == 3
    )
    client.patch(f"/api/admin/variants/{v3['id']}", json={"wholesale_price": 4500}, headers=h)
    r = client.post(url, json={"per_ml": 100}, headers=h)
    assert r.status_code == 422 and "оптовая" in r.json()["detail"]
    assert decant_prices(client, p["id"], h)[5] == (6200, True)

    # The shop's switch is said in the answer.
    show_decants(db, False)
    r = client.post(url, json={"per_ml": 1500}, headers=h)
    assert r.json()["show_decants"] is False


def test_decant_prices_refusals(client, db, h):
    no_bottle = make(
        client,
        h,
        db,
        "Amouage",
        "Epic",
        [{"volume_ml": 100, "retail_price": 0, "is_active": False}],
    )
    r = client.post(
        f"/api/admin/products/{no_bottle['id']}/decant-prices", json={"multiplier": 1.5}, headers=h
    )
    assert r.status_code == 422 and "флакона" in r.json()["detail"]
    # «₸ за мл» typed needs no bottle.
    r = client.post(
        f"/api/admin/products/{no_bottle['id']}/decant-prices", json={"per_ml": 1000}, headers=h
    )
    assert r.status_code == 200
    brand = db.scalar(select(Brand).where(Brand.name == "Amouage"))
    tree = categories.load_tree(db)
    cosmetics = next(n for n in tree.by_id.values() if n.kind.value == "cosmetics")
    cream = client.post(
        "/api/admin/products",
        json={"brand_id": brand.id, "name": "Крем", "category_id": cosmetics.id},
        headers=h,
    ).json()
    r = client.post(
        f"/api/admin/products/{cream['id']}/decant-prices", json={"per_ml": 1000}, headers=h
    )
    assert r.status_code == 422 and "нет распивов" in r.json()["detail"]
    assert (
        client.post(
            "/api/admin/products/99999/decant-prices", json={"per_ml": 1}, headers=h
        ).status_code
        == 404
    )


def test_decant_prices_never_zero_or_too_big(client, db, h):
    p = make(client, h, db, "Amouage", "Interlude", [{"volume_ml": 100, "retail_price": 90000}])
    url = f"/api/admin/products/{p['id']}/decant-prices"
    r = client.post(url, json={"per_ml": 0.01, "show": True}, headers=h)
    assert r.status_code == 422 and "0 ₸" in r.json()["detail"]
    r = client.post(url, json={"per_ml": 9999999999.99}, headers=h)
    assert r.status_code == 422 and "слишком большая" in r.json()["detail"]
    assert decant_prices(client, p["id"], h)[3] == (0, False)
    # In bulk: such a product is a problem row, never written.
    huge = make(client, h, db, "Byredo", "Huge", [{"volume_ml": 1, "retail_price": 9999999999}])
    r = client.post(
        "/api/admin/products/decant-prices",
        json={"product_ids": [huge["id"]], "multiplier": 20, "dry_run": False},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["ready"] == 0
    assert r.json()["rows"][0]["problem"] == "цена распива слишком большая"
    assert decant_prices(client, huge["id"], h)[3] == (0, False)


def test_card_and_bulk_round_the_same(client, db, h):
    # 22 007 ₸ / 100 ml × 1.5 = 330.1 → 331 ₸ per ml (the card's «₸ за мл»), 3 ml → 1 000 ₸.
    a = make(client, h, db, "Amouage", "A", [{"volume_ml": 100, "retail_price": 22007}])
    b = make(client, h, db, "Amouage", "B", [{"volume_ml": 100, "retail_price": 22007}])
    r = client.post(
        f"/api/admin/products/{a['id']}/decant-prices", json={"multiplier": 1.5}, headers=h
    )
    assert r.status_code == 200
    row = client.post(
        "/api/admin/products/decant-prices", json={"product_ids": [b["id"]]}, headers=h
    ).json()["rows"][0]
    assert row["per_ml"] == 331
    assert [d["price"] for d in row["decants"]] == [1000, 1660, 3310]
    assert [x[0] for x in decant_prices(client, a["id"], h).values()] == [1000, 1660, 3310]


def test_decant_prices_from_a_shown_bottle_and_every_option(client, db, h):
    p = make(
        client,
        h,
        db,
        "Amouage",
        "Interlude",
        [
            {"volume_ml": 50, "retail_price": 60000},
            {"volume_ml": 100, "retail_price": 300000, "is_active": False},
        ],
    )
    # The hidden 100 ml bottle's old price is not used: 1 200 ₸ per ml × 1.5 = 1 800 ₸.
    row = client.post(
        "/api/admin/products/decant-prices", json={"product_ids": [p["id"]]}, headers=h
    ).json()["rows"][0]
    assert row["bottle_ml"] == 50 and row["per_ml"] == 1800
    # Two decants of 5 ml (two options): a price by size sets both.
    r = client.post(
        f"/api/admin/products/{p['id']}/variants",
        json={
            "volume_ml": 5,
            "option": "Ролик",
            "is_decant": True,
            "retail_price": 0,
            "is_active": False,
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    r = client.post(
        f"/api/admin/products/{p['id']}/decant-prices", json={"prices": {"5": 7000}}, headers=h
    )
    assert r.status_code == 200 and r.json()["changed"] == 2
    fives = [
        v["retail_price"]
        for v in r.json()["product"]["variants"]
        if v["is_decant"] and v["volume_ml"] == 5
    ]
    assert fives == [7000, 7000]


def test_bulk_decant_prices(client, db, h):
    a = make(client, h, db, "Amouage", "Interlude", [{"volume_ml": 100, "retail_price": 90000}])
    b = make(client, h, db, "Byredo", "Gypsy Water", [{"volume_ml": 50, "retail_price": 40000}])
    none = make(client, h, db, "Byredo", "Bal", [])
    url = "/api/admin/products/decant-prices"

    r = client.post(url, json={}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["dry_run"] is True and out["ready"] == 2 and out["changed"] == 0
    rows = {row["product_id"]: row for row in out["rows"]}
    assert rows[none["id"]]["problem"] == "нет флакона с ценой на сайте"
    assert rows[a["id"]]["per_ml"] == 1350 and rows[a["id"]]["bottle_ml"] == 100
    assert [d["price"] for d in rows[a["id"]]["decants"]] == [4050, 6800, 13500]
    assert [d["price"] for d in rows[b["id"]]["decants"]] == [3600, 6000, 12000]
    # The check wrote nothing.
    assert decant_prices(client, a["id"], h)[3] == (0, False)

    assert {
        row["product_id"]
        for row in client.post(url, json={"brand_id": a["brand_id"]}, headers=h).json()["rows"]
    } == {a["id"]}

    # Applied to the chosen products only, ticked on, in the price history.
    r = client.post(
        url,
        json={"product_ids": [a["id"], none["id"]], "dry_run": False, "multiplier": 2},
        headers=h,
    )
    out = r.json()
    assert out["dry_run"] is False and out["ready"] == 1 and out["changed"] == 3
    assert decant_prices(client, a["id"], h) == {
        3: (5400, True),
        5: (9000, True),
        10: (18000, True),
    }
    assert decant_prices(client, b["id"], h)[3] == (0, False)
    assert set(db.scalars(select(PriceChange.source))) == {"Цены распивов"}
    # «Только пустые»: a product with a priced decant is left out.
    rows = client.post(url, json={"only_empty": True}, headers=h).json()["rows"]
    assert a["id"] not in {row["product_id"] for row in rows}
    # Without ticking them on.
    client.post(url, json={"product_ids": [b["id"]], "dry_run": False, "show": False}, headers=h)
    assert decant_prices(client, b["id"], h)[3] == (3600, False)


# ---------- A suggestion's photo for an existing product ----------


def test_card_photo(client, db, h, monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "fragrance_source_url", "")
    assert client.get("/api/admin/cards/suggest", headers=h).json()["enabled"] is False
    monkeypatch.setattr(get_settings(), "fragrance_source_url", "https://www.parfumo.com")
    assert client.get("/api/admin/cards/suggest", headers=h).json()["enabled"] is True
    monkeypatch.setattr(get_settings(), "media_dir", tmp_path)
    monkeypatch.setattr(get_settings(), "r2_bucket", "")
    buf = io.BytesIO()
    Image.new("RGB", (300, 400), "white").save(buf, "PNG")
    monkeypatch.setattr(fragrance_source, "fetch", lambda url, limit=None: buf.getvalue())
    r = client.post(
        "/api/admin/cards/photo", json={"image_url": "https://evil.example/x.png"}, headers=h
    )
    assert r.status_code == 422
    r = client.post(
        "/api/admin/cards/photo", json={"image_url": "https://media.parfumo.com/x.png"}, headers=h
    )
    assert r.status_code == 200, r.text
    assert r.json()["url"].startswith("/media/products/")
    # Suggestions off on this server: no photo taken either.
    monkeypatch.setattr(get_settings(), "fragrance_source_url", "")
    r = client.post(
        "/api/admin/cards/photo", json={"image_url": "https://media.parfumo.com/x.png"}, headers=h
    )
    assert r.status_code == 409


# ---------- Merging brands ----------


def test_merge_brands(client, db, h):
    a = make(client, h, db, "Kilian", "Angels Share", [{"volume_ml": 50, "retail_price": 100000}])
    b = make(client, h, db, "By Kilian", "Good Girl", [])
    source = db.get(Brand, a["brand_id"])
    target = db.get(Brand, b["brand_id"])
    source_id, target_id = source.id, target.id
    source.logo_url = "/media/kilian.png"
    source.description = "Дом"
    target.description = "Свой текст"
    target.is_top = False
    source.is_top = True
    db.commit()
    promo = client.post(
        "/api/admin/promotions",
        json={"title": "Kilian -10%", "discount_percent": 10, "brand_ids": [source.id]},
        headers=h,
    )
    assert promo.status_code == 201, promo.text

    assert (
        client.post(
            f"/api/admin/brands/{source.id}/merge", json={"into_id": source.id}, headers=h
        ).status_code
        == 422
    )
    assert (
        client.post(
            f"/api/admin/brands/{source.id}/merge", json={"into_id": 99999}, headers=h
        ).status_code
        == 404
    )
    r = client.post(f"/api/admin/brands/{source.id}/merge", json={"into_id": target.id}, headers=h)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["product_count"] == 2
    db.expire_all()
    assert db.get(Brand, source_id) is None
    merged = db.get(Brand, target_id)
    assert merged.logo_url == "/media/kilian.png"  # its own was empty
    assert merged.description == "Свой текст"  # its own kept
    assert merged.is_top is True
    assert db.get(Product, a["id"]).brand_id == target_id
    promotion = db.get(Promotion, promo.json()["id"])
    assert [x.id for x in promotion.brands] == [target_id]


def test_merge_refused_on_the_same_product(client, db, h):
    a = make(client, h, db, "Kilian", "Angels Share", [], type="EDP")
    make(client, h, db, "Kilian", "Good Girl", [])
    b = make(client, h, db, "By Kilian", "angels  share", [], type="Eau de Parfum")
    r = client.post(
        f"/api/admin/brands/{a['brand_id']}/merge", json={"into_id": b["brand_id"]}, headers=h
    )
    assert r.status_code == 409
    assert "Angels Share EDP" in r.json()["detail"] and "Good Girl" not in r.json()["detail"]
    db.expire_all()
    assert db.get(Product, a["id"]).brand_id == a["brand_id"]


def _in_thread(call) -> tuple[threading.Thread, dict]:
    out: dict = {}
    t = threading.Thread(target=lambda: out.update(r=call()), daemon=True)
    t.start()
    return t, out


def test_a_product_written_during_a_merge_gets_no_500(client, db, h):
    a = make(client, h, db, "Kilian", "Angels Share", [])
    b = make(client, h, db, "By Kilian", "Good Girl", [])
    source_id, target_id = a["brand_id"], b["brand_id"]
    section = _perfume_section(db)
    # A merge holds the brand (FOR UPDATE) when a new product of it is saved: the save waits, and
    # once the brand is gone it says so (422), never a foreign-key 500.
    with SessionLocal() as merge:
        merge.execute(select(Brand.id).where(Brand.id == source_id).with_for_update())
        t, out = _in_thread(
            lambda: client.post(
                "/api/admin/products",
                json={"brand_id": source_id, "name": "Love", "category_id": section},
                headers=h,
            )
        )
        t.join(1)
        assert t.is_alive()
        merge.execute(
            update(Product).where(Product.brand_id == source_id).values(brand_id=target_id)
        )
        merge.execute(delete(Brand).where(Brand.id == source_id))
        merge.commit()
        t.join(10)
    assert out["r"].status_code == 422 and "Бренд" in out["r"].json()["detail"]

    # The other way round: a product being saved holds its brand, the merge waits for it and
    # moves the new product too.
    c = make(client, h, db, "Kiliann", "Black Phantom", [])
    with SessionLocal() as saving:
        saving.execute(
            select(Brand.id).where(Brand.id == c["brand_id"]).with_for_update(key_share=True)
        )
        t, out = _in_thread(
            lambda: client.post(
                f"/api/admin/brands/{c['brand_id']}/merge", json={"into_id": target_id}, headers=h
            )
        )
        t.join(1)
        assert t.is_alive()
        late = Product(name="Late", brand_id=c["brand_id"], category_id=section)
        saving.add(late)
        saving.commit()
        late_id = late.id
        t.join(10)
    assert out["r"].status_code == 200, out["r"].text
    db.expire_all()
    assert db.get(Product, late_id).brand_id == target_id
