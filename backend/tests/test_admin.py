import io
from decimal import Decimal

from openpyxl import Workbook, load_workbook
from sqlalchemy import delete, select

from app.models import Product, ProductVariant, User, UserRole
from app.services import categories
from tests.conftest import login, make_user
from tests.test_orders import CHECKOUT


def xlsx(rows: list[list]) -> bytes:
    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_admin_endpoints_require_admin(client, auth):
    assert client.get("/api/admin/stats").status_code == 401
    assert client.get("/api/admin/stats", headers=auth(UserRole.wholesale)).status_code == 403
    assert client.get("/api/admin/stats", headers=auth(UserRole.admin)).status_code == 200


def test_brand_crud(client, auth, catalog):
    h = auth(UserRole.admin)
    r = client.post("/api/admin/brands", json={"name": " Kilian "}, headers=h)
    assert r.status_code == 201
    brand_id = r.json()["id"]
    assert r.json()["name"] == "Kilian"
    assert client.post("/api/admin/brands", json={"name": "Kilian"}, headers=h).status_code == 409

    r = client.patch(f"/api/admin/brands/{brand_id}", json={"name": "By Kilian"}, headers=h)
    assert r.json()["name"] == "By Kilian"
    # Brand with products cannot be deleted.
    r = client.delete(f"/api/admin/brands/{catalog['dior'].id}", headers=h)
    assert r.status_code == 409
    assert client.delete(f"/api/admin/brands/{brand_id}", headers=h).status_code == 204


def test_admin_brands_count_every_product(client, auth, catalog):
    """The products list's brand filter offers brands with products and their counts: the admin
    list counts hidden products too (Dior: Sauvage, J'adore, Hidden), and a brand with none says
    0 rather than dropping out (the «Бренды» page lists it to delete)."""
    h = auth(UserRole.admin)
    client.post("/api/admin/brands", json={"name": "Amouage"}, headers=h)
    rows = client.get("/api/admin/brands", headers=h).json()
    assert [(b["name"], b["product_count"]) for b in rows] == [
        ("Amouage", 0),
        ("Chanel", 1),
        ("Dior", 3),
    ]
    rows = client.get("/api/admin/brands", params={"q": "dio"}, headers=h).json()
    assert [(b["name"], b["product_count"]) for b in rows] == [("Dior", 3)]


def test_product_and_variant_crud(client, auth, catalog):
    h = auth(UserRole.admin)
    payload = {
        "brand_id": catalog["chanel"].id,
        "name": "Chance",
        "type": "EDT",
        "gender": "female",
        "variants": [
            {"volume_ml": 50, "retail_price": 100, "wholesale_price": 90, "stock": 3},
            {"volume_ml": 100, "retail_price": 180, "sku": ""},
        ],
    }
    r = client.post("/api/admin/products", json=payload, headers=h)
    assert r.status_code == 201, r.text
    product = r.json()
    # …and the hidden 3 / 5 / 10 ml decants a new perfume gets with it.
    assert [v["volume_ml"] for v in product["variants"] if not v["is_decant"]] == [50, 100]
    assert sorted(v["volume_ml"] for v in product["variants"] if v["is_decant"]) == [3, 5, 10]
    assert product["variants"][1]["sku"] is None

    # Duplicate volume.
    r = client.post(
        f"/api/admin/products/{product['id']}/variants",
        json={"volume_ml": 50, "retail_price": 1},
        headers=h,
    )
    assert r.status_code == 409

    # Price order validation (wholesale must not exceed retail).
    r = client.post(
        f"/api/admin/products/{product['id']}/variants",
        json={"volume_ml": 30, "retail_price": 50, "wholesale_price": 60},
        headers=h,
    )
    assert r.status_code == 422
    vid = product["variants"][0]["id"]
    r = client.patch(f"/api/admin/variants/{vid}", json={"wholesale_price": 150}, headers=h)
    assert r.status_code == 422
    r = client.patch(f"/api/admin/variants/{vid}", json={"stock": 11, "bulk_price": 70}, headers=h)
    assert r.status_code == 200
    assert (r.json()["stock"], r.json()["bulk_price"]) == (11, 70)

    r = client.patch(
        f"/api/admin/products/{product['id']}",
        json={"is_active": False, "description": "Новый"},
        headers=h,
    )
    assert r.json()["is_active"] is False
    assert client.get(f"/api/products/{product['id']}").status_code == 404

    r = client.get("/api/admin/products", params={"q": "chance"}, headers=h)
    assert r.json()["total"] == 1
    r = client.get("/api/admin/products", params={"no_variants": True}, headers=h)
    assert [p["name"] for p in r.json()["items"]] == ["Hidden", "J'adore"]

    # The 50 ml has stock and stock movements: hidden, never deleted.
    r = client.delete(f"/api/admin/variants/{vid}", headers=h)
    assert r.status_code == 409
    assert "Отключите у него «Показывать на сайте»" in r.json()["detail"]
    r = client.delete(f"/api/admin/products/{product['id']}", headers=h)
    assert r.status_code == 409
    assert "Показывать на сайте" in r.json()["detail"]
    # The 100 ml, made with no stock and never changed, has no history: it goes.
    v100 = product["variants"][1]["id"]
    assert client.delete(f"/api/admin/variants/{v100}", headers=h).status_code == 204


def test_filter_products_without_a_photo(client, auth, catalog, db):
    h = auth(UserRole.admin)
    # A product photo, a bottle photo only, and an emptied field that is no photo at all.
    catalog["coco"].image_url = "/media/coco.jpg"
    catalog["sauvage100"].photo_url = "/media/sauvage-100.jpg"
    catalog["hidden"].image_url = ""
    db.commit()

    r = client.get("/api/admin/products", params={"no_photo": True}, headers=h).json()
    assert (r["total"], [p["name"] for p in r["items"]]) == (2, ["Hidden", "J'adore"])
    # It adds to the other filters.
    r = client.get(
        "/api/admin/products", params={"no_photo": True, "is_active": True}, headers=h
    ).json()
    assert [p["name"] for p in r["items"]] == ["J'adore"]


def test_deleting_product_keeps_order_history(client, auth, catalog, db):
    buyer = auth()
    order = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": catalog["coco50"].id, "quantity": 1}]},
        headers=buyer,
    ).json()
    h = auth(UserRole.admin)
    # A product that was ordered is hidden, not deleted.
    r = client.delete(f"/api/admin/products/{catalog['coco'].id}", headers=h)
    assert r.status_code == 409
    # One deleted before that rule (or by hand in the database) still leaves the order whole.
    db.execute(delete(Product).where(Product.id == catalog["coco"].id))
    db.commit()
    item = client.get(f"/api/orders/{order['id']}", headers=buyer).json()["items"][0]
    assert item["variant_id"] is None
    assert item["product_name"] == "Coco Mademoiselle"


def test_user_management(client, auth, db):
    h = auth(UserRole.admin)
    make_user(db, "shop@example.com")
    shop_headers = login(client, "shop@example.com")
    client.post(
        "/api/me/wholesale-request",
        json={"company_name": "ТОО Парфюм", "phone": "+7 700"},
        headers=shop_headers,
    )

    r = client.get("/api/admin/users", params={"wholesale_requested": True}, headers=h)
    assert [u["email"] for u in r.json()["items"]] == ["shop@example.com"]
    uid = r.json()["items"][0]["id"]

    r = client.patch(f"/api/admin/users/{uid}", json={"role": "wholesale"}, headers=h)
    assert r.json()["role"] == "wholesale"
    assert r.json()["wholesale_requested"] is False
    # The new role applies immediately to existing tokens.
    assert client.get("/api/me", headers=shop_headers).json()["role"] == "wholesale"

    r = client.patch(f"/api/admin/users/{uid}", json={"is_active": False}, headers=h)
    assert r.json()["is_active"] is False
    assert client.get("/api/me", headers=shop_headers).status_code == 401

    r = client.post(
        "/api/admin/users",
        json={"email": "Bulk@Example.com", "password": "password123", "role": "bulk_wholesale"},
        headers=h,
    )
    assert r.status_code == 201
    assert r.json()["email"] == "bulk@example.com"
    login(client, "bulk@example.com")


def test_admin_cannot_demote_or_delete_self(client, db):
    admin = make_user(db, "admin@example.com", UserRole.admin)
    h = login(client, "admin@example.com")
    r = client.patch(f"/api/admin/users/{admin.id}", json={"role": "retail"}, headers=h)
    assert r.status_code == 409
    assert client.delete(f"/api/admin/users/{admin.id}", headers=h).status_code == 409


def test_order_status_workflow(client, auth, catalog, db):
    buyer = auth()
    order = client.post(
        "/api/orders",
        json={**CHECKOUT, "items": [{"variant_id": catalog["coco50"].id, "quantity": 4}]},
        headers=buyer,
    ).json()
    h = auth(UserRole.admin)
    url = f"/api/admin/orders/{order['id']}"

    r = client.get("/api/admin/orders", params={"status": "new"}, headers=h)
    assert r.json()["items"][0]["items_count"] == 4
    assert r.json()["items"][0]["user_email"].endswith("@example.com")

    r = client.patch(url, json={"status": "processing", "admin_note": "Позвонить"}, headers=h)
    assert (r.json()["status"], r.json()["admin_note"]) == ("processing", "Позвонить")
    assert client.patch(url, json={"status": "shipped"}, headers=h).status_code == 200
    # Customer can no longer cancel.
    assert client.post(f"/api/orders/{order['id']}/cancel", headers=buyer).status_code == 409

    assert client.patch(url, json={"status": "cancelled"}, headers=h).status_code == 200
    db.expire_all()
    assert db.get(ProductVariant, catalog["coco50"].id).stock == 10
    # Final state.
    assert client.patch(url, json={"status": "new"}, headers=h).status_code == 409


def test_pricing_settings(client, auth):
    h = auth(UserRole.admin)
    payload = {
        "mode": "item_quantity",
        "wholesale_min_order_amount": 100000,
        "bulk_min_order_amount": 500000,
        "wholesale_min_item_qty": 3,
        "bulk_min_item_qty": 10,
    }
    r = client.put("/api/admin/settings/pricing", json=payload, headers=h)
    assert r.status_code == 200
    assert r.json()["mode"] == "item_quantity"
    r = client.put(
        "/api/admin/settings/pricing", json={**payload, "bulk_min_item_qty": 2}, headers=h
    )
    assert r.status_code == 422


def test_import_excel(client, auth, db):
    h = auth(UserRole.admin)
    # fmt: off
    rows = [
        ["Каталог ароматов"],  # title row before the header
        [],
        ["Бренд", "Название", "Тип", "Категория", "Пол", "Стойкость", "Верхние ноты",
         "Ноты сердца", "Базовые ноты", "Описание", "Объём, мл", "Цена", "Опт", "Крупный опт",
         "Остаток", "Лишняя колонка"],
        ["Chanel", "Chance", "Eau de Toilette", "Цветочные", "Женский", "Средняя", "Розовый перец",
         "Жасмин", "Пачули", "Черновик", None, None, None, None, None, "x"],
        ["Chanel", "Chance", "EDT", None, None, None, None, None, None, None,
         "50 мл", "45 000", "40000", "35000", 5, None],
        ["Dior", "Sauvage", "туалетная вода", "Фужерные", "муж.", "4-6 ч", None, None, None, None,
         100, 60000.0, None, None, "3", None],
        ["Dior", "Bad", "EDP", None, "непонятно", None, None, None, None, None,
         None, None, None, None, None, None],
        ["", "Без бренда", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
        ["Tom Ford", "Oud Wood", "Parfum", None, "Unisex", None, None, None, None, None,
         50, 100, 120, None, None, None],
    ]
    # fmt: on
    content = xlsx(rows)
    files = {"file": ("catalog.xlsx", content, "application/octet-stream")}

    dry = client.post("/api/admin/import/catalog?dry_run=true", files=files, headers=h).json()
    assert dry["dry_run"] is True
    assert db.query(Product).count() == 0

    report = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert report["rows_total"] == 6
    assert report["brands_created"] == 3
    assert report["products_created"] == 3  # Chance, Sauvage, Oud Wood
    assert report["variants_created"] == 2
    assert report["unmapped_columns"] == ["Лишняя колонка"]
    errors = {e["row"]: e["error"] for e in report["errors"]}
    assert set(errors) == {7, 8, 9}
    assert "пол" in errors[7]
    assert "бренд" in errors[8]
    assert "Оптовая цена" in errors[9]

    chance = db.query(Product).filter_by(name="Chance").one()
    assert (chance.type, chance.gender.value, chance.category) == ("EDT", "female", "Цветочные")
    v = chance.variants[0]
    assert (v.volume_ml, v.retail_price, v.wholesale_price, v.bulk_price, v.stock) == (
        50,
        Decimal("45000.00"),
        Decimal("40000.00"),
        Decimal("35000.00"),
        5,
    )
    sauvage = db.query(Product).filter_by(name="Sauvage").one()
    assert (sauvage.type, sauvage.gender.value) == ("EDT", "male")

    # Re-import is idempotent.
    again = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert (again["products_created"], again["products_updated"], again["variants_created"]) == (
        0,
        0,
        0,
    )
    assert db.query(Product).count() == 3


def test_import_csv_and_bad_file(client, auth):
    h = auth(UserRole.admin)
    csv_content = "Бренд;Название;Пол\nKilian;Angels' Share;унисекс\n".encode("cp1251")
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.csv", csv_content, "text/csv")},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert r.json()["products_created"] == 1

    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.xlsx", b"garbage", "application/octet-stream")},
        headers=h,
    )
    assert r.status_code == 422
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.csv", b"a;b\n1;2\n", "text/csv")},
        headers=h,
    )
    assert r.status_code == 422


def test_import_template_roundtrip(client, auth, db):
    h = auth(UserRole.admin)
    r = client.get("/api/admin/import/template", headers=h)
    assert r.status_code == 200
    report = client.post(
        "/api/admin/import/catalog",
        files={"file": ("t.xlsx", r.content, "application/octet-stream")},
        headers=h,
    ).json()
    assert report["errors"] == []
    assert (report["products_created"], report["variants_created"]) == (3, 6)
    # The template shows how to mark a tester: the 100 ml bottle and the 100 ml tester.
    assert report["tester_rows"] == 1
    variants = db.scalars(select(ProductVariant).order_by(ProductVariant.id)).all()
    kinds = [(v.volume_ml, v.option, v.is_tester) for v in variants]
    assert kinds == [
        (50, "", False),
        (100, "", False),
        (100, "", True),
        (50, "", False),
        # And a bag without a volume, in two colours.
        (None, "Чёрная", False),
        (None, "Бежевая", False),
    ]
    # And how to place a product in the catalog tree: «Уход за лицом / Кремы».
    tree = categories.load_tree(db)
    placed = {p.name: tree.full_name(p.category_id) for p in db.scalars(select(Product))}
    assert placed == {
        "Coco Mademoiselle": "Парфюмерия",
        "Moisture Surge 100H": "Уход за лицом / Кремы",
        "Косметичка дорожная": "Аксессуары",
    }


def test_export_imports_back_unchanged(client, auth, db):
    h = auth(UserRole.admin)
    # fmt: off
    rows = [
        ["Бренд", "Название", "Тип", "Пол", "Верхние ноты", "Объём", "Тестер", "Цена", "Опт",
         "Артикул", "Штрихкод", "Активен", "Себестоимость"],
        ["Chanel", "Chance", "EDT", "Женский", "Розовый перец", 50, "нет", 45000, 40000,
         "CH-50", "0012345678905, 3145891253317", None, 28125.5],
        ["Chanel", "Chance", "EDT", None, None, 100, "да", 60000.5, None, None, None, None, None],
        ["Dior", "Bad", "EDP", "Мужской", None, None, None, None, None, None, None, "нет", None],
    ]
    # fmt: on
    files = {"file": ("c.xlsx", xlsx(rows), "application/octet-stream")}
    first = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert first["errors"] == [] and first["barcodes_added"] == 2

    r = client.get("/api/admin/import/export", headers=h)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats")
    sheet = load_workbook(io.BytesIO(r.content)).active
    header, *cells = [list(row) for row in sheet.iter_rows(values_only=True)]
    assert header[:4] == ["Бренд", "Название", "Раздел", "Тип"]
    assert "Остаток" not in header
    got = [dict(zip(header, row, strict=True)) for row in cells]
    assert [(g["Название"], g["Объём, мл"], g["Тестер"]) for g in got] == [
        ("Chance", 50, "нет"),
        ("Chance", 100, "да"),
        ("Bad", None, None),  # no volumes yet: one row for the product
    ]
    assert got[0]["Штрихкод"] == "0012345678905, 3145891253317"
    assert (got[0]["Пол"], got[0]["Активен"], got[2]["Активен"]) == ("Женский", "да", "нет")
    assert got[1]["Розничная цена"] == 60000.5
    # Rows without a section went to the first perfume section, and say so.
    assert {g["Раздел"] for g in got} == {"Парфюмерия"}
    assert (got[0]["Себестоимость"], got[1]["Себестоимость"]) == (28125.5, None)

    # Imported back as is, it changes nothing.
    files = {"file": ("catalog.xlsx", r.content, "application/octet-stream")}
    report = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert report["errors"] == [] and report["unmapped_columns"] == []
    assert report["barcodes_added"] == 0
    counts = ("products_created", "products_updated", "variants_created", "variants_updated")
    assert [report[k] for k in counts] == [0, 0, 0, 0]
    assert db.query(Product).count() == 2

    # A product typed in by hand is found by its exported row too.
    bad = db.query(Product).filter_by(name="Bad").one()
    bad.name, bad.type = "Bad  Boy", "Парфюмерная вода"
    db.commit()
    files = {"file": ("catalog.xlsx", client.get("/api/admin/import/export", headers=h).content)}
    report = client.post("/api/admin/import/catalog", files=files, headers=h).json()
    assert [report[k] for k in counts] == [0, 0, 0, 0]


def test_products_export_follows_the_list_filters(client, auth, db):
    h = auth(UserRole.admin)
    # fmt: off
    rows = [
        ["Бренд", "Название", "Тип", "Объём", "Цена", "Штрихкод"],
        ["Chanel", "Chance", "EDT", 50, 45000, "3145891253317"],
        ["Chanel", "Chance", "EDT", 100, 60000, None],
        ["Dior", "Sauvage", "EDT", 100, 60000, None],
        ["Tom Ford", "Oud Wood", "EDP", 50, 90000, "0888066024099"],
    ]
    # fmt: on
    files = {"file": ("c.xlsx", xlsx(rows), "application/octet-stream")}
    assert client.post("/api/admin/import/catalog", files=files, headers=h).json()["errors"] == []

    def export(**query):
        r = client.get("/api/admin/products/export", params=query, headers=h)
        assert r.status_code == 200, r.text
        header, *cells = load_workbook(io.BytesIO(r.content)).active.iter_rows(values_only=True)
        return [(c[header.index("Название")], c[header.index("Объём, мл")]) for c in cells]

    listed = client.get("/api/admin/products?no_barcode=true", headers=h).json()["items"]
    assert sorted(p["name"] for p in listed) == ["Chance", "Sauvage"]
    # Without a barcode: only the volumes that have none, to fill in at the next receipt.
    assert export(no_barcode="true") == [("Chance", 100), ("Sauvage", 100)]
    chanel = db.query(Product).filter_by(name="Chance").one().brand_id
    assert export(brand_id=chanel) == [("Chance", 50), ("Chance", 100)]
    assert len(export()) == 4
    assert client.get("/api/admin/products/export").status_code == 401


def test_stats(client, auth, catalog, db):
    h = auth(UserRole.admin)
    s = client.get("/api/admin/stats", headers=h).json()
    assert s["products_total"] == 4
    assert s["products_without_variants"] == 2
    assert s["users_by_role"]["admin"] == 1
    assert db.query(User).count() == 1


def test_bootstrap_from_env(db, monkeypatch):
    from app.cli import bootstrap

    monkeypatch.setenv("ADMIN_EMAIL", "Owner@Example.com")
    monkeypatch.setenv("ADMIN_PASSWORD", "ownerpass123")
    monkeypatch.setenv("SEED_DEMO", "true")
    bootstrap()
    bootstrap()  # second start: nothing is duplicated or overwritten
    admin = db.query(User).filter_by(email="owner@example.com").one()
    assert admin.role == UserRole.admin
    assert db.query(Product).count() == 20
    assert db.query(ProductVariant).filter_by(is_tester=True).count() == 3
    assert db.query(User).count() == 4  # admin + 3 demo accounts


def test_seed_demo_twice_keeps_one_bottle_and_one_tester(db):
    from app.seed import seed_demo

    seed_demo()
    seed_demo()
    variants = db.scalars(select(ProductVariant)).all()
    kinds = [(v.product_id, v.volume_ml, v.is_tester) for v in variants]
    assert len(kinds) == len(set(kinds))
    assert sum(v.is_tester for v in variants) == 3


def test_database_url_gets_psycopg_driver():
    from app.config import Settings

    s = Settings(database_url="postgres://u:p@h:5432/d")
    assert s.database_url == "postgresql+psycopg://u:p@h:5432/d"
    s = Settings(database_url="postgresql://u:p@h/d")
    assert s.database_url == "postgresql+psycopg://u:p@h/d"


def test_products_found_by_article_and_barcode(client, auth, catalog, db):
    from app.models import VariantBarcode

    h = auth(UserRole.admin)
    catalog["coco50"].sku = "CH-CM-50"
    db.add(VariantBarcode(variant_id=catalog["sauvage100"].id, code="0348901250146"))
    db.commit()
    find = lambda q: [  # noqa: E731
        p["name"]
        for p in client.get("/api/admin/products", params={"q": q}, headers=h).json()["items"]
    ]
    assert find("ch-cm-50") == ["Coco Mademoiselle"]
    assert find("0348901250146") == ["Sauvage"]
    assert find("348901250146") == ["Sauvage"]  # UPC-A: the same code without the leading 0
    assert find("coco") == ["Coco Mademoiselle"]


def test_stock_tiles_and_their_lists_agree(client, auth, catalog, db):
    h = auth(UserRole.admin)
    # coco50: 10, coco100: 2 (few), sauvage100: 0 (out)
    stats = client.get("/api/admin/stats", headers=h).json()
    assert (stats["variants_few"], stats["variants_out"]) == (1, 1)
    names = lambda **f: [  # noqa: E731
        p["name"] for p in client.get("/api/admin/products", params=f, headers=h).json()["items"]
    ]
    assert names(stock_state="few") == ["Coco Mademoiselle"]
    assert names(stock_state="out") == ["Sauvage"]
    assert names(stock_state="minus") == []
    catalog["coco50"].cost_price = None
    db.commit()
    assert names(no_cost=True) == ["Coco Mademoiselle"]


def test_a_taken_article_names_its_volume(client, auth, catalog, db):
    h = auth(UserRole.admin)
    catalog["coco50"].sku = "CH-CM-50"
    db.commit()
    r = client.patch(
        f"/api/admin/variants/{catalog['sauvage100'].id}", json={"sku": "CH-CM-50"}, headers=h
    )
    assert r.status_code == 409
    assert r.json()["detail"] == "Артикул CH-CM-50 уже у «Chanel Coco Mademoiselle, 50 мл»"


def test_deleted_accounts_can_be_left_out(client, auth, db):
    h = auth(UserRole.admin)
    make_user(db, "deleted-99@deleted.invalid")
    make_user(db, "anna@example.com")
    emails = lambda **f: {  # noqa: E731
        u["email"] for u in client.get("/api/admin/users", params=f, headers=h).json()["items"]
    }
    assert "deleted-99@deleted.invalid" in emails()
    assert "deleted-99@deleted.invalid" not in emails(include_deleted=False)
    assert "anna@example.com" in emails(include_deleted=False)
