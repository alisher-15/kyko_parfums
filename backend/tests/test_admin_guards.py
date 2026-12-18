"""Guards of the admin catalog: a volume with history is hidden, never deleted; «Без цен /
объёмов» ignores empty decants; no volume is shown or sold at 0 ₸; the importer writes a file's
stock only when asked."""

import io

from openpyxl import Workbook
from sqlalchemy import select

from app.models import (
    PriceChange,
    PriceFormat,
    ProductVariant,
    StockMovement,
    Supplier,
    SupplierLink,
    UserRole,
)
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
        assert words in detail and "Отключите у него «Показывать на сайте»" in detail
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
    assert "Отключите «Показывать на сайте»" in r.json()["detail"]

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


def test_price_changes_and_supplier_links_are_not_history(client, auth, catalog, db):
    """A card made by mistake can go after a price fix; its price history and its price-list
    links go with it (the line is unmatched again)."""
    h = auth(UserRole.admin)
    p = new_product(
        client, h, catalog["dior"].id, "Repriced", [{"volume_ml": 50, "retail_price": 50000}]
    )
    vid = bottle(p, 50)
    r = client.patch(f"/api/admin/variants/{vid}", json={"retail_price": 5000}, headers=h)
    assert r.status_code == 200, r.text
    assert db.scalar(select(PriceChange.id).where(PriceChange.variant_id == vid))
    supplier = Supplier(name="Guard supplier", price_format=PriceFormat.barcode_kzt)
    db.add(supplier)
    db.flush()
    db.add(
        SupplierLink(supplier_id=supplier.id, key="repriced 50", line="Repriced 50", variant_id=vid)
    )
    db.commit()

    assert client.delete(f"/api/admin/variants/{vid}", headers=h).status_code == 204
    db.expire_all()
    assert db.get(ProductVariant, vid) is None
    assert db.scalar(select(PriceChange.id).where(PriceChange.variant_id == vid)) is None
    assert db.scalar(select(SupplierLink.id).where(SupplierLink.supplier_id == supplier.id)) is None

    # The same for a whole product.
    p = new_product(
        client, h, catalog["dior"].id, "Repriced 2", [{"volume_ml": 50, "retail_price": 50000}]
    )
    client.patch(f"/api/admin/variants/{bottle(p, 50)}", json={"retail_price": 5000}, headers=h)
    assert client.delete(f"/api/admin/products/{p['id']}", headers=h).status_code == 204


def test_card_undo_uses_the_same_history_as_delete(client, auth, catalog, db):
    """«Отменить» under a price line refuses a volume whose stock came and went (critic A1): it
    would erase the stock journal the admin's delete keeps. A price fix alone doesn't block it."""
    h = auth(UserRole.admin)

    def card(name: str) -> int:
        r = client.post(
            "/api/admin/cards",
            json={"brand": "Undo Brand", "name": name, "volume_ml": 50},
            headers=h,
        )
        assert r.status_code == 201, r.text
        return r.json()["variant_id"]

    vid = card("Moved")
    for body in ({"retail_price": 2000, "stock": 3}, {"stock": 0}):
        r = client.patch(f"/api/admin/variants/{vid}", json=body, headers=h)
        assert r.status_code == 200, r.text
    assert client.delete(f"/api/admin/variants/{vid}", headers=h).status_code == 409
    r = client.delete(f"/api/admin/cards/{vid}", headers=h)
    assert r.status_code == 409, r.text
    assert "Показывать на сайте" in r.json()["detail"]
    db.expire_all()
    assert db.get(ProductVariant, vid) is not None
    assert db.scalar(select(StockMovement.id).where(StockMovement.variant_id == vid))

    vid = card("Repriced")
    r = client.patch(f"/api/admin/variants/{vid}", json={"retail_price": 2000}, headers=h)
    assert r.status_code == 200, r.text
    r = client.patch(f"/api/admin/variants/{vid}", json={"retail_price": 2500}, headers=h)
    assert client.delete(f"/api/admin/cards/{vid}", headers=h).status_code == 204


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


def test_no_variants_means_no_priced_volume(client, auth, catalog):
    """«Без цен / объёмов»: no volume with a price, shown or hidden. The filter and the overview
    tile agree (critic A4/B2)."""
    h = auth(UserRole.admin)
    brand = catalog["chanel"].id
    # A perfume made with no volume: only its three empty decants.
    bare = new_product(client, h, brand, "Bare", [])
    assert sum(v["is_decant"] for v in bare["variants"]) == 3
    # Only an unpriced hidden bottle, as a card from a price line without a price makes.
    new_product(
        client, h, brand, "Unpriced", [{"volume_ml": 50, "retail_price": 0, "is_active": False}]
    )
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
    names = sorted(p["name"] for p in r["items"])
    assert names == ["Bare", "Hidden", "J'adore", "Unpriced"]
    stats = client.get("/api/admin/stats", headers=h).json()
    assert stats["products_without_variants"] == len(names)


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


def test_full_row_save_of_a_legacy_zero_row(client, auth, catalog, db):
    """Both clients (and installed apps) send the whole row: a stock fix of an old row shown at
    0 ₸ is saved; a save that shows it or sets 0 ₸ on a shown row is refused (tester 4)."""
    h = auth(UserRole.admin)
    legacy = catalog["sauvage100"]
    legacy.retail_price = 0
    legacy.wholesale_price = None
    legacy.bulk_price = None
    db.commit()
    row = {
        "volume_ml": 100,
        "option": "",
        "is_tester": False,
        "is_decant": False,
        "retail_price": 0,
        "wholesale_price": None,
        "bulk_price": None,
        "cost_price": None,
        "sku": legacy.sku,
        "is_active": True,
    }
    url = f"/api/admin/variants/{legacy.id}"
    r = client.patch(url, json={**row, "stock": 6}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["stock"] == 6
    # Hidden at 0 ₸, then shown again at 0 ₸: refused.
    assert client.patch(url, json={**row, "is_active": False}, headers=h).status_code == 200
    r = client.patch(url, json={**row, "is_active": True}, headers=h)
    assert r.status_code == 422
    # A priced shown row can't be saved at 0 ₸.
    coco = catalog["coco50"]
    r = client.patch(
        f"/api/admin/variants/{coco.id}",
        json={"retail_price": 0, "wholesale_price": None, "bulk_price": None, "is_active": True},
        headers=h,
    )
    assert r.status_code == 422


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
    assert any("50 мл: цена 0 ₸ — объём создан скрытым" in e["error"] for e in report["errors"])


def test_importer_hides_a_shown_volume_set_to_zero(client, auth, catalog, db):
    """A file's price 0 for a shown volume hides it and says so (tester 3): it is never left on
    the site, or at the till, at 0 ₸."""
    h = auth(UserRole.admin)
    coco = catalog["coco50"]
    coco.wholesale_price = None
    coco.bulk_price = None
    db.commit()
    content = xlsx(
        [
            ["Бренд", "Название", "Тип", "Объём", "Цена"],
            ["Chanel", "Coco Mademoiselle", "EDP", 50, 0],
        ]
    )
    files = {"file": ("c.xlsx", content, "application/octet-stream")}
    url = "/api/admin/import/catalog"
    dry = client.post(url, params={"dry_run": True}, files=files, headers=h).json()
    assert any("объём скрыт с сайта" in e["error"] for e in dry["errors"])
    report = client.post(url, files=files, headers=h).json()
    assert report["variants_updated"] == 1
    assert [e["row"] for e in report["errors"] if "объём скрыт с сайта" in e["error"]] == [2]
    db.expire_all()
    v = db.get(ProductVariant, coco.id)
    assert v.retail_price == 0 and not v.is_active


def test_till_refuses_a_line_at_zero(client, auth, catalog, db):
    """An old row shown at 0 ₸ is not sold at the till for nothing (critic A3)."""
    legacy = catalog["sauvage100"]
    legacy.retail_price = 0
    legacy.wholesale_price = None
    legacy.bulk_price = None
    legacy.stock = 5
    db.commit()
    h = auth(UserRole.cashier)
    items = [
        {"variant_id": legacy.id, "quantity": 1},
        {"variant_id": catalog["coco50"].id, "quantity": 1},
    ]
    quote = client.post("/api/admin/store/quote", json={"items": items}, headers=h)
    assert quote.status_code == 200, quote.text
    body = quote.json()
    assert body["can_submit"] is False
    assert any("цена 0 ₸ — задайте цену в карточке товара" in e for e in body["errors"])
    r = client.post("/api/admin/store/sales", json={"items": items}, headers=h)
    assert r.status_code == 409
    assert "цена 0 ₸" in r.json()["detail"]["message"]
    db.expire_all()
    assert db.get(ProductVariant, legacy.id).stock == 5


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
    # A dry run writes nothing, whatever it is asked (tester 5).
    dry = client.post(url, params={"dry_run": True, "stock": True}, files=files, headers=h).json()
    assert (dry["stock_column"], dry["stock_changes"], dry["stock_written"]) == (True, 2, False)
    # The clients send the flag as text: "false" and "0" are both read as false.
    for value in ("false", "0"):
        r = client.post(
            url, params={"dry_run": "true", "stock": value}, files=files, headers=h
        ).json()
        assert r["stock_written"] is False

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
