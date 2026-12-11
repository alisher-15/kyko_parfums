"""Guards of the admin catalog: a volume with history is hidden, never deleted; «Без цен /
объёмов» ignores empty decants; no volume is shown or sold at 0 ₸; the importer writes a file's
stock only when asked."""

import io

from openpyxl import Workbook
from sqlalchemy import select

from app.models import ProductVariant, UserRole
from tests.test_orders import CHECKOUT


def xlsx(rows: list[list]) -> bytes:
    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def new_product(client, h, brand_id: int, name: str, variants: list[dict]) -> dict:
    r = client.post(
        "/api/admin/products",
        json={"brand_id": brand_id, "name": name, "variants": variants},
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()


def bottle(product: dict, ml: int) -> int:
    return next(v["id"] for v in product["variants"] if v["volume_ml"] == ml and not v["is_decant"])


# ---------- Safe delete ----------


def test_volume_without_history_and_empty_decants_can_be_deleted(client, auth, catalog):
    h = auth(UserRole.admin)
    p = new_product(
        client, h, catalog["chanel"].id, "Fresh", [{"volume_ml": 50, "retail_price": 5}]
    )
    decant_ids = [v["id"] for v in p["variants"] if v["is_decant"]]
    assert len(decant_ids) == 3
    # The auto-made empty decants have no history.
    assert client.delete(f"/api/admin/variants/{decant_ids[0]}", headers=h).status_code == 204
    # A product of volumes without history goes whole.
    assert client.delete(f"/api/admin/products/{p['id']}", headers=h).status_code == 204
    assert client.get(f"/api/admin/products/{p['id']}", headers=h).status_code == 404
    # A catalog volume with no stock and nothing pointing at it goes too.
    sauvage = catalog["sauvage100"].id
    assert client.delete(f"/api/admin/variants/{sauvage}", headers=h).status_code == 204


def test_volume_with_stock_or_history_is_refused(client, auth, catalog, db):
    h = auth(UserRole.admin)
    brand = catalog["dior"].id

    def refused(vid: int, words: str) -> None:
        r = client.delete(f"/api/admin/variants/{vid}", headers=h)
        assert r.status_code == 409, r.text
        detail = r.json()["detail"]
        assert words in detail and "Снимите галочку «На сайте»" in detail
        assert db.get(ProductVariant, vid) is not None

    # Stock on hand (set directly, no journal).
    refused(catalog["coco50"].id, "остаток 10 шт.")

    # Stock that came and went: the journal stays.
    p = new_product(client, h, brand, "Moved", [{"volume_ml": 50, "retail_price": 5, "stock": 2}])
    vid = bottle(p, 50)
    assert (
        client.patch(f"/api/admin/variants/{vid}", json={"stock": 0}, headers=h).status_code == 200
    )
    refused(vid, "движения склада")

    # A price changed once.
    p = new_product(client, h, brand, "Repriced", [{"volume_ml": 50, "retail_price": 5}])
    vid = bottle(p, 50)
    client.patch(f"/api/admin/variants/{vid}", json={"retail_price": 6}, headers=h)
    refused(vid, "история цен")

    # Sold online and then cancelled: stock back to 0 but the order line stays.
    p = new_product(client, h, brand, "Ordered", [{"volume_ml": 50, "retail_price": 5}])
    vid = bottle(p, 50)
    client.patch(f"/api/admin/products/{p['id']}", json={"is_active": True}, headers=h)
    buyer = auth()
    order = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": vid, "quantity": 1}]},
        headers=buyer,
    )
    assert order.status_code == 201, order.text
    refused(vid, "заказы")
    # The product with it is refused as a whole, and says which volume and why.
    r = client.delete(f"/api/admin/products/{p['id']}", headers=h)
    assert r.status_code == 409
    assert "50 мл: остаток -1 шт." in r.json()["detail"]
    assert "Показывать на сайте" in r.json()["detail"]

    # On a draft receipt and a draft stock count, nothing posted yet.
    p = new_product(client, h, brand, "Documents", [{"volume_ml": 50, "retail_price": 5}])
    vid = bottle(p, 50)
    rid = client.post("/api/admin/receipts", json={}, headers=h).json()["id"]
    r = client.post(
        f"/api/admin/receipts/{rid}/lines",
        json={"variant_id": vid, "quantity": 1, "cost_price": 3},
        headers=h,
    )
    assert r.status_code == 200, r.text
    refused(vid, "приёмки")
    p = new_product(client, h, brand, "Counted", [{"volume_ml": 50, "retail_price": 5}])
    vid = bottle(p, 50)
    cid = client.post("/api/admin/counts", json={}, headers=h).json()["id"]
    r = client.post(
        f"/api/admin/counts/{cid}/lines", json={"variant_id": vid, "quantity": 0}, headers=h
    )
    assert r.status_code == 200, r.text
    refused(vid, "пересчёты")


def test_card_undo_keeps_its_own_rules(client, auth, catalog, db):
    """DELETE /admin/cards/{id} still removes a card's volume when nothing uses it."""
    h = auth(UserRole.admin)
    r = client.post(
        "/api/admin/cards",
        json={
            "brand": "Undo Brand",
            "name": "Undo",
            "volume_ml": 50,
            "retail_price": 100,
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    made = r.json()
    r = client.delete(
        f"/api/admin/cards/{made['variant_id']}",
        params={"product_created": True, "brand_created": True},
        headers=h,
    )
    assert r.status_code == 204, r.text


# ---------- «Без цен / объёмов» ----------


def test_no_variants_ignores_empty_decants(client, auth, catalog):
    h = auth(UserRole.admin)
    brand = catalog["chanel"].id
    # A perfume made with no volume: only its three empty decants.
    bare = new_product(client, h, brand, "Bare", [])
    assert sum(v["is_decant"] for v in bare["variants"]) == 3
    # One with a bottle, and one whose decant is priced (filled in, even if not shown yet).
    new_product(client, h, brand, "Bottled", [{"volume_ml": 50, "retail_price": 5}])
    priced = new_product(client, h, brand, "Priced decant", [])
    decant = next(v for v in priced["variants"] if v["is_decant"])
    r = client.patch(
        f"/api/admin/variants/{decant['id']}",
        json={"retail_price": 500, "is_active": False},
        headers=h,
    )
    assert r.status_code == 200, r.text

    r = client.get("/api/admin/products", params={"no_variants": True}, headers=h).json()
    assert [p["name"] for p in r["items"]] == ["Bare", "Hidden", "J'adore"]
    stats = client.get("/api/admin/stats", headers=h).json()
    assert stats["products_without_variants"] == 3


# ---------- No volume at 0 ₸ ----------


def test_admin_refuses_a_shown_volume_without_price(client, auth, catalog, db):
    h = auth(UserRole.admin)
    pid = catalog["no_price"].id
    url = f"/api/admin/products/{pid}/variants"
    r = client.post(url, json={"volume_ml": 50, "retail_price": 0}, headers=h)
    assert r.status_code == 422
    assert r.json()["detail"] == "Чтобы показывать объём на сайте, задайте его цену"
    r = client.post(url, json={"volume_ml": 50, "is_tester": True, "retail_price": 0}, headers=h)
    assert r.json()["detail"] == "Чтобы показывать тестер на сайте, задайте его цену"
    # Hidden it can be saved, and shown once it has a price.
    r = client.post(url, json={"volume_ml": 50, "retail_price": 0, "is_active": False}, headers=h)
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    r = client.patch(f"/api/admin/variants/{vid}", json={"is_active": True}, headers=h)
    assert r.status_code == 422
    r = client.patch(
        f"/api/admin/variants/{vid}", json={"is_active": True, "retail_price": 900}, headers=h
    )
    assert r.status_code == 200
    # A shown volume can't lose its price.
    r = client.patch(f"/api/admin/variants/{vid}", json={"retail_price": 0}, headers=h)
    assert r.status_code == 422
    # A new product with a shown unpriced volume is refused whole.
    r = client.post(
        "/api/admin/products",
        json={
            "brand_id": catalog["dior"].id,
            "name": "Zero",
            "variants": [{"volume_ml": 100, "retail_price": 0}],
        },
        headers=h,
    )
    assert r.status_code == 422
    assert r.json()["detail"] == "Чтобы показывать объём на сайте, задайте его цену"

    # An old row shown at 0 ₸ can still get its stock fixed.
    legacy = catalog["sauvage100"]
    legacy.retail_price = 0
    legacy.wholesale_price = None
    legacy.bulk_price = None
    db.commit()
    r = client.patch(f"/api/admin/variants/{legacy.id}", json={"stock": 4}, headers=h)
    assert r.status_code == 200, r.text


def test_customers_never_see_or_buy_a_volume_at_zero(client, auth, catalog, db):
    legacy = catalog["sauvage100"]
    legacy.retail_price = 0
    legacy.wholesale_price = None
    legacy.bulk_price = None
    legacy.stock = 5
    db.commit()
    sauvage = catalog["sauvage"].id
    # The product has no other volume: no price in the list, no volume on its page.
    listed = client.get("/api/products").json()
    item = next(p for p in listed["items"] if p["id"] == sauvage)
    assert item["min_price"] is None
    detail = client.get(f"/api/products/{sauvage}").json()
    assert detail["variants"] == []
    quote = client.post(
        "/api/cart/quote", json={"items": [{"variant_id": legacy.id, "quantity": 1}]}
    ).json()
    assert quote["unavailable_variant_ids"] == [legacy.id]
    r = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": legacy.id, "quantity": 1}]},
        headers=auth(),
    )
    assert r.status_code in (409, 422), r.text
    # The till keeps working for the other volumes.
    h = auth(UserRole.admin)
    r = client.post(
        "/api/admin/store/quote",
        json={"items": [{"variant_id": catalog["coco50"].id, "quantity": 1}]},
        headers=h,
    )
    assert r.status_code == 200, r.text
    r = client.post(
        "/api/admin/store/sales",
        json={"items": [{"variant_id": catalog["coco50"].id, "quantity": 1}]},
        headers=h,
    )
    assert r.status_code == 201, r.text


def test_importer_hides_an_unpriced_volume(client, auth, db):
    h = auth(UserRole.admin)
    content = xlsx(
        [
            ["Бренд", "Название", "Объём", "Цена"],
            ["Zero Brand", "Zero", 50, 0],
            ["Zero Brand", "Zero", 100, 15000],
        ]
    )
    files = {"file": ("c.xlsx", content, "application/octet-stream")}
    report = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert report["variants_created"] == 2
    rows = db.execute(
        select(ProductVariant.volume_ml, ProductVariant.is_active).order_by(
            ProductVariant.volume_ml
        )
    ).all()
    assert [tuple(r) for r in rows] == [(50, False), (100, True)]


# ---------- The importer's stock column ----------


def test_import_writes_stock_only_when_asked(client, auth, catalog, db):
    h = auth(UserRole.admin)
    rows = [
        ["Бренд", "Название", "Тип", "Объём", "Цена", "Остаток"],
        ["Chanel", "Coco Mademoiselle", "EDP", 50, 100, 3],  # 10 → 3
        ["Chanel", "Coco Mademoiselle", "EDP", 100, 150, 2],  # unchanged
        ["Stock Brand", "New", "EDP", 30, 900, 4],  # a new volume with stock
    ]
    files = {"file": ("c.xlsx", xlsx(rows), "application/octet-stream")}
    url = "/api/admin/import/catalog"

    dry = client.post(url, params={"dry_run": True, "stock": False}, files=files, headers=h).json()
    assert (dry["stock_column"], dry["stock_changes"], dry["stock_written"]) == (True, 2, False)

    report = client.post(url, params={"stock": False}, files=files, headers=h).json()
    assert (report["stock_column"], report["stock_changes"], report["stock_written"]) == (
        True,
        2,
        False,
    )
    db.expire_all()
    assert db.get(ProductVariant, catalog["coco50"].id).stock == 10
    new = db.scalar(select(ProductVariant).where(ProductVariant.volume_ml == 30))
    assert new.stock == 0

    # Installed apps send no `stock`: the column is written, as before.
    report = client.post(url, files=files, headers=h).json()
    assert report["stock_written"] is True
    db.expire_all()
    assert db.get(ProductVariant, catalog["coco50"].id).stock == 3
    assert db.get(ProductVariant, new.id).stock == 4

    # A file without the column says so.
    plain = xlsx([["Бренд", "Название", "Объём", "Цена"], ["Chanel", "Chance", 50, 100]])
    report = client.post(
        url,
        params={"dry_run": True},
        files={"file": ("p.xlsx", plain, "application/octet-stream")},
        headers=h,
    ).json()
    assert (report["stock_column"], report["stock_changes"], report["stock_written"]) == (
        False,
        0,
        False,
    )
