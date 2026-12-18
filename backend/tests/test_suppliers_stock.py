"""Supplier management, «не наш товар» lines, card prices, receipt and count lists, «Что не
отсканировано» and «Заказ поставщику»."""

import io
from decimal import Decimal

import pytest
from openpyxl import load_workbook
from sqlalchemy import select

from app.models import (
    Category,
    DocumentStatus,
    PriceFormat,
    ProductVariant,
    StockReceipt,
    StockReceiptItem,
    Supplier,
    SupplierLink,
    SupplierPrice,
    UserRole,
)
from tests.test_orders import CHECKOUT
from tests.test_suppliers import _link, _upload, kanat_file, suppliers  # noqa: F401


@pytest.fixture
def owner(client, auth):
    return auth(UserRole.admin)


# ---------- Suppliers ----------


def test_owner_adds_renames_and_deletes_a_supplier(client, owner, auth, db, suppliers):  # noqa: F811
    r = client.post(
        "/api/admin/suppliers", json={"name": "  Ая   Парфюм ", "price_format": "barcode_kzt"}
    )
    assert r.status_code == 401
    staff = auth(UserRole.warehouse)
    r = client.post(
        "/api/admin/suppliers", json={"name": "Ая", "price_format": "barcode_kzt"}, headers=staff
    )
    assert r.status_code == 403

    r = client.post(
        "/api/admin/suppliers",
        json={"name": "  Ая   Парфюм ", "price_format": "barcode_kzt", "is_main": True},
        headers=owner,
    )
    assert r.status_code == 201, r.text
    made = r.json()
    assert (made["name"], made["price_format"], made["is_main"]) == (
        "Ая Парфюм",
        "barcode_kzt",
        False,
    )
    # The same name in another case is refused; so is an unknown format.
    r = client.post(
        "/api/admin/suppliers", json={"name": "ая парфюм", "price_format": "usd_1c"}, headers=owner
    )
    assert r.status_code == 409
    r = client.post(
        "/api/admin/suppliers", json={"name": "Новый", "price_format": "pdf"}, headers=owner
    )
    assert r.status_code == 422
    names = [s["name"] for s in client.get("/api/admin/suppliers", headers=owner).json()]
    assert names == ["Канат", "Ая Парфюм", "Эрик"]

    # A draft receipt naming it follows the new name (its prices are found by name); a posted
    # one keeps the old name.
    draft = StockReceipt(supplier="ая парфюм")
    db.add(draft)
    db.commit()
    sid = made["id"]
    r = client.patch(f"/api/admin/suppliers/{sid}", json={"name": "Эрик"}, headers=owner)
    assert r.status_code == 409
    r = client.patch(
        f"/api/admin/suppliers/{sid}",
        json={"name": "Ая", "price_format": "usd_1c", "is_main": True},
        headers=owner,
    )
    assert r.status_code == 200, r.text
    assert (r.json()["name"], r.json()["price_format"], r.json()["is_main"]) == (
        "Ая",
        "usd_1c",
        False,
    )
    db.refresh(draft)
    assert draft.supplier == "Ая"
    assert db.get(Supplier, suppliers["kanat"].id).is_main

    # Receipts name it: not deleted until they are gone.
    r = client.delete(f"/api/admin/suppliers/{sid}", headers=owner)
    assert r.status_code == 409 and "приёмки" in r.json()["detail"]
    db.delete(draft)
    db.commit()
    assert client.delete(f"/api/admin/suppliers/{sid}", headers=owner).status_code == 204
    assert db.get(Supplier, sid) is None
    assert client.delete(f"/api/admin/suppliers/{sid}", headers=owner).status_code == 404


def test_a_supplier_in_use_and_the_main_one_are_not_deleted(
    client,
    owner,
    db,
    catalog,
    suppliers,  # noqa: F811
):
    kanat, erik = suppliers["kanat"], suppliers["erik"]
    r = client.delete(f"/api/admin/suppliers/{kanat.id}", headers=owner)
    assert (r.status_code, r.json()["detail"]) == (409, "Основного поставщика удалить нельзя")
    _link(client, owner, erik, "Some line", None)
    r = client.delete(f"/api/admin/suppliers/{erik.id}", headers=owner)
    assert r.status_code == 409 and "сопоставление строк" in r.json()["detail"]
    db.query(SupplierLink).delete()
    db.add(
        SupplierPrice(
            supplier_id=erik.id, variant_id=catalog["coco50"].id, price=Decimal(10), line="x"
        )
    )
    db.commit()
    r = client.delete(f"/api/admin/suppliers/{erik.id}", headers=owner)
    assert r.status_code == 409 and "цены товаров" in r.json()["detail"]
    assert db.get(Supplier, erik.id) is not None


def test_ignored_lines_are_listed_searched_and_given_back(client, owner, catalog, suppliers):  # noqa: F811
    kanat = suppliers["kanat"]
    for line in ("Lattafa Asad EdP 100", "Lattafa Yara EdP 100", "Armaf Club De Nuit 105"):
        _link(client, owner, kanat, line, None)
    _link(client, owner, kanat, "Chanel Coco 50", catalog["coco50"].id)
    url = f"/api/admin/suppliers/{kanat.id}/ignored"
    lines = [x["line"] for x in client.get(url, headers=owner).json()]
    assert sorted(lines) == [
        "Armaf Club De Nuit 105",
        "Lattafa Asad EdP 100",
        "Lattafa Yara EdP 100",
    ]
    found = client.get(url, params={"q": "  LATTAFA   yara"}, headers=owner).json()
    assert [x["line"] for x in found] == ["Lattafa Yara EdP 100"]
    page = client.get(url, params={"limit": 2, "offset": 2}, headers=owner).json()
    assert len(page) == 1
    # «Вернуть»: the existing unlink.
    r = client.delete(
        f"/api/admin/suppliers/{kanat.id}/links",
        params={"line": "Lattafa Yara EdP 100"},
        headers=owner,
    )
    assert r.status_code == 204
    assert len(client.get(url, headers=owner).json()) == 2
    # The line is unmatched again in the next check.
    report = _upload(client, owner, kanat, kanat_file([("Lattafa Yara EdP 100", 9000)]))
    assert [u["line"] for u in report["unmatched"]] == ["Lattafa Yara EdP 100"]
    assert client.get(url, headers={}).status_code == 401


# ---------- A card with wholesale prices ----------


def test_a_card_takes_wholesale_and_bulk_prices(client, owner, db, suppliers):  # noqa: F811
    kanat = suppliers["kanat"]
    body = {
        "supplier_id": kanat.id,
        "line": "AFNAN 9 PM U EdP 100",
        "brand": "Afnan",
        "name": "9 PM",
        "type": "EDP",
        "volume_ml": 100,
    }
    r = client.post("/api/admin/cards", json={**body, "wholesale_price": 9000}, headers=owner)
    assert (r.status_code, r.json()["detail"]) == (
        422,
        "Оптовые цены указываются вместе с розничной",
    )
    r = client.post(
        "/api/admin/cards",
        json={**body, "retail_price": 12000, "wholesale_price": 13000},
        headers=owner,
    )
    assert (r.status_code, r.json()["detail"]) == (
        422,
        "Оптовая цена не может быть выше розничной",
    )
    r = client.post(
        "/api/admin/cards", json={**body, "volume_ml": None, "retail_price": 1}, headers=owner
    )
    assert (r.status_code, r.json()["detail"]) == (
        422,
        "Укажите объём, мл: у парфюмерии он обязателен",
    )
    r = client.post(
        "/api/admin/cards",
        json={**body, "retail_price": 15000, "wholesale_price": 12000, "bulk_price": 11000},
        headers=owner,
    )
    assert r.status_code == 201, r.text
    product = client.get(f"/api/admin/products/{r.json()['product_id']}", headers=owner).json()
    v = next(x for x in product["variants"] if x["id"] == r.json()["variant_id"])
    assert (v["retail_price"], v["wholesale_price"], v["bulk_price"], v["is_active"]) == (
        15000,
        12000,
        11000,
        True,
    )
    # The first cost from the list keeps the prices and remembers all three markups.
    _upload(client, owner, kanat, kanat_file([(body["line"], 10000)]), apply=True)
    product = client.get(f"/api/admin/products/{r.json()['product_id']}", headers=owner).json()
    v = next(x for x in product["variants"] if x["id"] == r.json()["variant_id"])
    assert (v["cost_price"], v["retail_markup"], v["wholesale_markup"], v["bulk_markup"]) == (
        10000,
        50,
        20,
        10,
    )


# ---------- Receipt and count lists ----------


def test_receipts_are_filtered_searched_and_paged(client, owner, auth, db):
    for i in range(7):
        db.add(
            StockReceipt(
                supplier="Канат" if i % 2 else "Эрик",
                number=f"А-{i}",
                status="posted" if i < 3 else "draft",
            )
        )
    db.commit()
    url = "/api/admin/receipts"
    every = client.get(url, headers=owner).json()
    assert [r["id"] for r in every] == [7, 6, 5, 4, 3, 2, 1]
    assert [
        r["id"] for r in client.get(url, params={"status": "posted"}, headers=owner).json()
    ] == [
        3,
        2,
        1,
    ]
    assert [r["id"] for r in client.get(url, params={"q": "канат"}, headers=owner).json()] == [
        6,
        4,
        2,
    ]
    assert [r["id"] for r in client.get(url, params={"q": "а-5"}, headers=owner).json()] == [6]
    assert [r["id"] for r in client.get(url, params={"q": "№ 2"}, headers=owner).json()] == [2]
    assert client.get(url, params={"q": "100%"}, headers=owner).json() == []
    page = client.get(url, params={"limit": 3, "offset": 3}, headers=owner).json()
    assert [r["id"] for r in page] == [4, 3, 2]
    # The warehouse reads them too, and the select of registered suppliers.
    staff = auth(UserRole.warehouse)
    assert len(client.get(url, params={"offset": 5}, headers=staff).json()) == 2


def test_receipt_supplier_select_lists_registered_suppliers(client, auth, db, suppliers):  # noqa: F811
    staff = auth(UserRole.warehouse)
    db.add(StockReceipt(supplier="Другой ИП"))
    db.commit()
    url = "/api/admin/receipts/suppliers"
    assert client.get(url, headers=staff).json() == ["Канат", "Эрик", "Другой ИП"]
    assert client.get(url, params={"registered": True}, headers=staff).json() == ["Канат", "Эрик"]


def test_counts_are_filtered_searched_and_paged(client, owner):
    for note in ("Витрина", "Склад", "витрина 2"):
        client.post("/api/admin/counts", json={"note": note}, headers=owner)
    url = "/api/admin/counts"
    assert [c["id"] for c in client.get(url, params={"q": "витрина"}, headers=owner).json()] == [
        3,
        1,
    ]
    assert [c["id"] for c in client.get(url, params={"q": "2"}, headers=owner).json()] == [3, 2]
    assert client.get(url, params={"status": "posted"}, headers=owner).json() == []
    assert [c["id"] for c in client.get(url, params={"offset": 1}, headers=owner).json()] == [2, 1]


# ---------- «Что не отсканировано» ----------


def test_missing_volumes_of_a_brand_are_added_as_zero(client, auth, db, catalog):
    staff = auth(UserRole.warehouse)
    coco50, coco100, sauvage = catalog["coco50"], catalog["coco100"], catalog["sauvage100"]
    # Sauvage: 0 in stock but one unit set aside for an order not shipped: still on the shelf.
    sauvage.stock = 1
    db.commit()
    item = {"variant_id": sauvage.id, "quantity": 1}
    r = client.post("/api/orders", json={**CHECKOUT, "items": [item]}, headers=auth())
    assert r.status_code == 201, r.text
    # A minus owed to customers is not looked for (a 0 line would erase it).
    coco100.stock = -2
    db.commit()

    count = client.post("/api/admin/counts", json={}, headers=staff).json()
    cid = count["id"]
    url = f"/api/admin/counts/{cid}/missing"
    assert client.get(url, headers=staff).status_code == 422
    chanel = client.get(url, params={"brand_id": catalog["chanel"].id}, headers=staff).json()
    assert [(m["variant_id"], m["expected"]) for m in chanel] == [(coco50.id, 10)]
    dior = client.get(url, params={"brand_id": catalog["dior"].id}, headers=staff).json()
    assert [(m["variant_id"], m["expected"]) for m in dior] == [(sauvage.id, 1)]

    scopes = client.get(f"{url}/scopes", headers=staff).json()
    assert [(b["name"], b["missing"]) for b in scopes["brands"]] == [("Chanel", 1), ("Dior", 1)]

    # A scanned volume drops out of the list.
    client.post(
        f"/api/admin/counts/{cid}/lines",
        json={"variant_id": coco50.id, "quantity": 9},
        headers=staff,
    )
    assert client.get(url, params={"brand_id": catalog["chanel"].id}, headers=staff).json() == []

    r = client.post(
        f"/api/admin/counts/{cid}/zero-lines",
        json={"variant_ids": [sauvage.id, coco50.id, sauvage.id]},
        headers=staff,
    )
    assert r.status_code == 200, r.text
    lines = {i["variant_id"]: (i["counted"], i["expected"]) for i in r.json()["items"]}
    # The counted line keeps its 9; Sauvage is «not on the shelf».
    assert lines == {coco50.id: (9, 10), sauvage.id: (0, 1)}
    r = client.post(
        f"/api/admin/counts/{cid}/zero-lines", json={"variant_ids": [999999]}, headers=staff
    )
    assert r.status_code == 404
    client.post(f"/api/admin/counts/{cid}/post", headers=staff)
    r = client.post(
        f"/api/admin/counts/{cid}/zero-lines", json={"variant_ids": [coco100.id]}, headers=staff
    )
    assert r.status_code == 409
    for headers in ({}, auth(UserRole.cashier)):
        assert client.get(f"{url}/scopes", headers=headers).status_code in (401, 403)


def test_missing_volumes_of_a_section(client, owner, db, catalog):
    count = client.post("/api/admin/counts", json={}, headers=owner).json()
    perfume = db.scalars(select(Category).order_by(Category.id)).first()
    group = Category(name="Женские", parent_id=perfume.id, kind=perfume.kind)
    care = Category(name="Уход", kind="cosmetics", position=9)
    db.add_all([group, care])
    db.flush()
    catalog["coco"].category_id = group.id
    catalog["sauvage"].category_id = care.id
    catalog["hidden"].category_id = perfume.id
    db.commit()
    section = perfume.id
    other = {"id": care.id}
    url = f"/api/admin/counts/{count['id']}/missing"
    got = client.get(url, params={"category_id": section}, headers=owner).json()
    assert [m["variant_id"] for m in got] == [catalog["coco100"].id, catalog["coco50"].id]
    got = client.get(url, params={"category_id": other["id"]}, headers=owner).json()
    assert got == []  # Sauvage has no stock
    got = client.get(
        url, params={"category_id": section, "brand_id": catalog["dior"].id}, headers=owner
    ).json()
    assert got == []
    scopes = client.get(f"{url}/scopes", headers=owner).json()
    assert [(c["id"], c["missing"]) for c in scopes["categories"]] == [(section, 2), (group.id, 2)]


# ---------- «Заказ поставщику» ----------


def _price(db, supplier, variant, price, line):
    db.add(
        SupplierPrice(
            supplier_id=supplier.id, variant_id=variant.id, price=Decimal(price), line=line
        )
    )


def test_supplier_order_follows_the_cost_rule(client, owner, auth, db, catalog, suppliers):  # noqa: F811
    kanat, erik = suppliers["kanat"], suppliers["erik"]
    coco50, coco100, sauvage = catalog["coco50"], catalog["coco100"], catalog["sauvage100"]
    coco50.stock = 3  # low: topped up to 5
    coco100.stock = -2  # owed to customers
    sauvage.stock = -1
    # Канат has Coco 100 (Эрик is cheaper but Канат is the main supplier); Coco 50 only Эрик.
    _price(db, kanat, coco100, 120, "CHANEL Coco Mademoiselle L EdP 100")
    _price(db, erik, coco100, 100, "Коко 100")
    _price(db, erik, coco50, 70, "Коко 50")
    db.commit()

    r = client.get(f"/api/admin/supplier-orders/{kanat.id}", headers=owner).json()
    assert [(x["variant_id"], x["quantity"], x["price"], x["line"]) for x in r["lines"]] == [
        (coco100.id, 2, 120, "CHANEL Coco Mademoiselle L EdP 100")
    ]
    assert [(x["variant_id"], x["quantity"], x["price"]) for x in r["no_price"]] == [
        (sauvage.id, 1, None)
    ]
    assert r["elsewhere"] == [{"supplier_id": erik.id, "supplier": "Эрик", "lines": 1}]
    assert r["target"] == 5
    r = client.get(f"/api/admin/supplier-orders/{erik.id}", headers=owner).json()
    assert [(x["variant_id"], x["quantity"], x["price"]) for x in r["lines"]] == [
        (coco50.id, 2, 70)
    ]
    r = client.get(
        f"/api/admin/supplier-orders/{erik.id}", params={"target": 10}, headers=owner
    ).json()
    assert r["lines"][0]["quantity"] == 7
    # Stock 0 and stock at the target are not suggested.
    coco50.stock = 5
    db.commit()
    r = client.get(f"/api/admin/supplier-orders/{erik.id}", headers=owner).json()
    assert r["lines"] == []

    # The owner's only: the warehouse and cashiers see nothing.
    for headers in ({}, auth(UserRole.warehouse), auth(UserRole.cashier)):
        url = f"/api/admin/supplier-orders/{kanat.id}"
        assert client.get(url, headers=headers).status_code in (401, 403)
    assert client.get("/api/admin/supplier-orders/999", headers=owner).status_code == 404


def test_supplier_order_to_excel_and_to_a_draft_receipt(client, owner, db, catalog, suppliers):  # noqa: F811
    kanat = suppliers["kanat"]
    coco50, coco100, sauvage = catalog["coco50"], catalog["coco100"], catalog["sauvage100"]
    coco100.stock = -2
    _price(db, kanat, coco100, 120, "CHANEL Coco 100")
    _price(db, kanat, coco50, 60, "CHANEL Coco 50")
    db.commit()

    r = client.get(f"/api/admin/supplier-orders/{kanat.id}/export", headers=owner)
    assert r.status_code == 200
    ws = load_workbook(io.BytesIO(r.content)).active
    rows = [list(row) for row in ws.iter_rows(values_only=True)]
    assert rows[1][:6] == ["Строка прайса", "Товар", "Артикул", "Штрихкод", "Остаток", "Заказать"]
    assert rows[2][0] == "CHANEL Coco 100" and rows[2][5] == 2 and rows[2][7] == 240
    # The owner's edits: another quantity, a line added by hand, an unknown volume skipped.
    r = client.get(
        f"/api/admin/supplier-orders/{kanat.id}/export",
        params={"items": f"{coco100.id}:4,{coco50.id}:1,999999:3"},
        headers=owner,
    )
    rows = [
        list(row) for row in load_workbook(io.BytesIO(r.content)).active.iter_rows(values_only=True)
    ]
    assert [(x[0], x[5], x[7]) for x in rows[2:4]] == [
        ("CHANEL Coco 100", 4, 480),
        ("CHANEL Coco 50", 1, 60),
    ]
    assert rows[-1][0] == "Итого" and rows[-1][5] == 5 and rows[-1][7] == 540
    bad = client.get(
        f"/api/admin/supplier-orders/{kanat.id}/export", params={"items": "1:x"}, headers=owner
    )
    assert bad.status_code == 422

    r = client.post(
        f"/api/admin/supplier-orders/{kanat.id}/receipt",
        json={
            "items": [
                {"variant_id": coco100.id, "quantity": 2},
                {"variant_id": sauvage.id, "quantity": 1},
                {"variant_id": coco100.id, "quantity": 1},
            ],
            "number": " ",
        },
        headers=owner,
    )
    assert r.status_code == 201, r.text
    receipt = r.json()
    assert (receipt["status"], receipt["supplier"], receipt["number"]) == ("draft", "Канат", None)
    # Канат's price where it has one; Sauvage (no price anywhere) falls back to its cost: none.
    assert [(i["variant_id"], i["quantity"], i["cost_price"]) for i in receipt["items"]] == [
        (coco100.id, 3, 120),
        (sauvage.id, 1, None),
    ]
    r = client.post(
        f"/api/admin/supplier-orders/{kanat.id}/receipt",
        json={"items": [{"variant_id": 999999, "quantity": 1}]},
        headers=owner,
    )
    assert r.status_code == 404
    assert db.query(StockReceipt).count() == 1
    r = client.post(
        f"/api/admin/supplier-orders/{kanat.id}/receipt", json={"items": []}, headers=owner
    )
    assert r.status_code == 422


def test_supplier_price_format_choices(client, owner):
    assert {f.value for f in PriceFormat} == {"usd_1c", "barcode_kzt"}


def test_similar_products_carry_their_volumes_to_link(client, owner, catalog):
    d = client.post(
        "/api/admin/cards/draft", json={"line": "CHANEL Coco Mademoiselle L EdP 75"}, headers=owner
    ).json()
    coco = next(s for s in d["similar"] if s["product_id"] == catalog["coco"].id)
    assert coco["variants"] == [
        {"variant_id": catalog["coco50"].id, "label": "50 мл"},
        {"variant_id": catalog["coco100"].id, "label": "100 мл"},
    ]
    assert coco["volumes"] == ["50 мл", "100 мл"]
    assert d["product"]["variants"] == coco["variants"]


# ---------- Review fixes ----------


def test_a_supplier_name_that_reads_as_an_import_column_is_refused(
    client,
    owner,
    db,
    catalog,
    suppliers,  # noqa: F811
):
    """«Цена {имя}» is skipped by the Excel import: a supplier «Опт» would stop «Цена опт»."""
    for name in ("Опт", "опт", "Розница", "Крупный опт", "Закупки", "Оптовая", "!!!"):
        r = client.post(
            "/api/admin/suppliers", json={"name": name, "price_format": "usd_1c"}, headers=owner
        )
        assert r.status_code == 422, name
        assert "колонкой импорта" in r.json()["detail"]
    erik = suppliers["erik"]
    r = client.patch(f"/api/admin/suppliers/{erik.id}", json={"name": "ОПТ"}, headers=owner)
    assert r.status_code == 422
    assert db.get(Supplier, erik.id).name == "Эрик"

    # The import still reads «Цена опт».
    content = "Бренд;Название;Тип;Объём, мл;Цена;Цена опт;Цена крупный опт\n"
    content += "Chanel;Coco Mademoiselle;EDP;50;100;66;60\n"
    files = {"file": ("c.csv", content.encode("cp1251"), "text/csv")}
    report = client.post("/api/admin/import/catalog", files=files, headers=owner).json()
    assert report["unmapped_columns"] == [] and report["errors"] == [], report
    db.refresh(catalog["coco50"])
    assert catalog["coco50"].wholesale_price == Decimal(66)


def test_two_creates_of_one_name_at_once_give_409(client, owner, db, monkeypatch):
    from app.routers.admin import suppliers as router

    # The check passes (as when the other save has not committed yet): the unique index answers.
    db.add(Supplier(name="Ая", price_format=PriceFormat.usd_1c))
    db.commit()
    monkeypatch.setattr(router, "_name_taken", lambda *a, **k: None)
    r = client.post(
        "/api/admin/suppliers", json={"name": "Ая", "price_format": "usd_1c"}, headers=owner
    )
    assert r.status_code == 409
    assert "уже есть" in r.json()["detail"]


def test_a_supplier_with_posted_receipts_keeps_its_name(client, owner, db, suppliers):  # noqa: F811
    """Receipts keep only the name: a rename would free the old one (delete guard, reuse)."""
    r = client.post(
        "/api/admin/suppliers", json={"name": "Ая", "price_format": "usd_1c"}, headers=owner
    )
    sid = r.json()["id"]
    db.add(StockReceipt(supplier="Ая", status=DocumentStatus.posted))
    draft = StockReceipt(supplier="ая")
    db.add(draft)
    db.commit()
    r = client.patch(f"/api/admin/suppliers/{sid}", json={"name": "Бэ"}, headers=owner)
    assert r.status_code == 409 and "проведены приёмки" in r.json()["detail"]
    # Only the letter case: the receipts still find it.
    r = client.patch(f"/api/admin/suppliers/{sid}", json={"name": "АЯ"}, headers=owner)
    assert r.status_code == 200 and r.json()["name"] == "АЯ"
    db.refresh(draft)
    assert draft.supplier == "АЯ"
    r = client.delete(f"/api/admin/suppliers/{sid}", headers=owner)
    assert r.status_code == 409 and "приёмки" in r.json()["detail"]
    # The old name is not free for another supplier.
    r = client.post(
        "/api/admin/suppliers", json={"name": "ая", "price_format": "usd_1c"}, headers=owner
    )
    assert r.status_code == 409


def test_the_main_suppliers_format_is_kept(client, owner, db, suppliers):  # noqa: F811
    kanat = suppliers["kanat"]
    r = client.patch(
        f"/api/admin/suppliers/{kanat.id}", json={"price_format": "barcode_kzt"}, headers=owner
    )
    assert r.status_code == 409
    db.refresh(kanat)
    assert kanat.price_format == PriceFormat.usd_1c
    # The same format sent back with a new name (as an edit form does) is fine.
    r = client.patch(
        f"/api/admin/suppliers/{kanat.id}",
        json={"name": "Канат ТОО", "price_format": "usd_1c"},
        headers=owner,
    )
    assert r.status_code == 200 and r.json()["name"] == "Канат ТОО"


def test_a_price_line_is_not_linked_to_a_decant(client, owner, db, catalog, suppliers):  # noqa: F811
    decant = ProductVariant(
        product_id=catalog["coco"].id, volume_ml=5, is_decant=True, retail_price=Decimal(20)
    )
    db.add(decant)
    db.commit()
    r = client.post(
        f"/api/admin/suppliers/{suppliers['erik'].id}/links",
        json={"line": "Коко 5", "variant_id": decant.id},
        headers=owner,
    )
    assert r.status_code == 422 and "распив" in r.json()["detail"]
    d = client.post(
        "/api/admin/cards/draft", json={"line": "CHANEL Coco Mademoiselle L EdP 75"}, headers=owner
    ).json()
    coco = next(s for s in d["similar"] if s["product_id"] == catalog["coco"].id)
    assert decant.id not in [v["variant_id"] for v in coco["variants"]]
    # Still shown among the product's volumes, only not offered to link.
    assert len(coco["volumes"]) == 3 and len(coco["variants"]) == 2


def test_zero_lines_skip_a_volume_gone_into_the_minus(client, auth, db, catalog):
    staff = auth(UserRole.warehouse)
    coco50, coco100 = catalog["coco50"], catalog["coco100"]
    cid = client.post("/api/admin/counts", json={}, headers=staff).json()["id"]
    # The list on screen was read; then Coco 100 was sold into a minus.
    coco100.stock = -3
    db.commit()
    r = client.post(
        f"/api/admin/counts/{cid}/zero-lines",
        json={"variant_ids": [coco50.id, coco100.id]},
        headers=staff,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["variant_id"] for i in body["items"]] == [coco50.id]
    assert (body["zero_added"], body["zero_skipped"]) == (1, 1)
    client.post(f"/api/admin/counts/{cid}/post", headers=staff)
    db.refresh(coco100)
    assert coco100.stock == -3  # still owed to customers


@pytest.mark.parametrize("q", ["²", "№²", "١", "  ", "№"])
def test_document_search_takes_any_digits(client, owner, q):
    for url in ("/api/admin/receipts", "/api/admin/counts"):
        assert client.get(url, params={"q": q}, headers=owner).status_code == 200


def test_supplier_order_leaves_out_hidden_volumes_and_counts_drafts(
    client,
    owner,
    db,
    catalog,
    suppliers,  # noqa: F811
):
    kanat, erik = suppliers["kanat"], suppliers["erik"]
    coco50, coco100, sauvage = catalog["coco50"], catalog["coco100"], catalog["sauvage100"]
    price = {"retail_price": Decimal(10)}
    hidden = ProductVariant(product_id=catalog["hidden"].id, volume_ml=30, stock=1, **price)
    off = ProductVariant(
        product_id=catalog["coco"].id, volume_ml=30, stock=2, is_active=False, **price
    )
    owed = ProductVariant(product_id=catalog["hidden"].id, volume_ml=10, stock=-2, **price)
    db.add_all([hidden, off, owed])
    coco50.stock = 1  # topped up to 5: 4
    coco100.stock = -3  # owed: 3
    sauvage.stock = 2  # no price anywhere: 3
    db.flush()
    for v in (hidden, off, owed, coco50, coco100):
        _price(db, kanat, v, 100, f"line {v.id}")
    db.commit()

    r = client.get(f"/api/admin/supplier-orders/{kanat.id}", headers=owner).json()
    got = {x["variant_id"]: x["quantity"] for x in r["lines"]}
    # A hidden product's volume and a hidden volume are not topped up; a minus is covered.
    assert got == {coco50.id: 4, coco100.id: 3, owed.id: 2}
    assert [x["variant_id"] for x in r["no_price"]] == [sauvage.id]

    # A draft receipt (any supplier's) already brings some: taken off.
    receipt = StockReceipt(supplier="Эрик")
    receipt.items = [
        StockReceiptItem(variant_id=coco50.id, label="x", quantity=3),
        StockReceiptItem(variant_id=coco100.id, label="x", quantity=3),
        StockReceiptItem(variant_id=sauvage.id, label="x", quantity=1),
    ]
    posted = StockReceipt(supplier="Эрик", status=DocumentStatus.posted)
    posted.items = [StockReceiptItem(variant_id=owed.id, label="x", quantity=2)]
    db.add_all([receipt, posted])
    db.commit()
    r = client.get(f"/api/admin/supplier-orders/{kanat.id}", headers=owner).json()
    got = {x["variant_id"]: (x["quantity"], x["in_drafts"]) for x in r["lines"]}
    assert got == {coco50.id: (1, 3), owed.id: (2, 0)}
    assert [(x["variant_id"], x["quantity"], x["in_drafts"]) for x in r["no_price"]] == [
        (sauvage.id, 2, 1)
    ]
    assert r["no_price_elsewhere"] == 0
    assert (r["main_supplier_id"], r["main_supplier"]) == (kanat.id, "Канат")

    # Volumes with no price are listed once: on the main supplier's page.
    r = client.get(f"/api/admin/supplier-orders/{erik.id}", headers=owner).json()
    assert r["no_price"] == [] and r["no_price_elsewhere"] == 1


def test_receipt_from_an_order_takes_the_last_posted_cost(client, owner, db, catalog, suppliers):  # noqa: F811
    kanat = suppliers["kanat"]
    coco50, sauvage = catalog["coco50"], catalog["sauvage100"]
    sauvage.cost_price = Decimal(40)
    old = StockReceipt(supplier="Эрик", status=DocumentStatus.posted)
    old.items = [StockReceiptItem(variant_id=coco50.id, label="x", quantity=1, cost_price=55)]
    db.add(old)
    db.commit()
    from datetime import UTC, datetime

    old.posted_at = datetime.now(UTC)
    db.commit()
    r = client.post(
        f"/api/admin/supplier-orders/{kanat.id}/receipt",
        json={
            "items": [
                {"variant_id": coco50.id, "quantity": 2},
                {"variant_id": sauvage.id, "quantity": 1},
            ]
        },
        headers=owner,
    )
    assert r.status_code == 201, r.text
    assert [(i["variant_id"], i["cost_price"]) for i in r.json()["items"]] == [
        (coco50.id, 55),
        (sauvage.id, 40),
    ]
