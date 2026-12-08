"""Product kinds by section: perfumes have volumes, cosmetics may not, accessories (bags) have
options instead of volumes and no testers (categories.check_variant)."""

from io import BytesIO

import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import select

from app.models import Brand, OrderItem, ProductVariant, UserRole, item_label, volume_label
from app.services import categories

CHECKOUT = {
    "contact_name": "Анна",
    "contact_phone": "+7 700 123 45 67",
    "delivery_city": "Алматы",
    "delivery_address": "ул. Абая, 1",
}


@pytest.fixture
def tree(db):
    return categories.load_tree(db)


def section(tree, path: str) -> int:
    found = categories.find(tree, path)
    assert found is not None, path
    return found.id


def new_product(client, h, db, category_id: int, name: str = "Косметичка") -> int:
    brand = db.scalar(select(Brand).where(Brand.name == "YSL")) or Brand(name="YSL")
    db.add(brand)
    db.commit()
    r = client.post(
        "/api/admin/products",
        json={"brand_id": brand.id, "name": name, "category_id": category_id},
        headers=h,
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def add_variant(client, h, pid: int, **body):
    return client.post(
        f"/api/admin/products/{pid}/variants",
        json={"retail_price": 9000, "stock": 3, **body},
        headers=h,
    )


def test_labels():
    assert volume_label(100) == "100 мл"
    assert volume_label(100, True) == "100 мл, тестер"
    assert volume_label(None, False, "Чёрная") == "Чёрная"
    assert volume_label(50, False, "02") == "50 мл, 02"
    assert volume_label(None) == ""
    assert item_label("Косметичка YSL", None) == "Косметичка YSL"
    assert item_label("Coco", 50, True) == "Coco, 50 мл, тестер"


def test_the_default_tree_has_accessories(tree):
    accessories = categories.find(tree, "Аксессуары")
    assert accessories is not None and accessories.kind == "accessories"


def test_each_kind_asks_for_its_own_fields(client, auth, db, tree):
    h = auth(UserRole.admin)

    # A perfume needs a volume.
    perfume = new_product(client, h, db, section(tree, "Парфюмерия"), "Libre")
    r = add_variant(client, h, perfume)
    assert r.status_code == 422 and "объём" in r.json()["detail"]
    r = add_variant(client, h, perfume, volume_ml=50)
    assert r.status_code == 201
    vid = r.json()["id"]
    r = client.patch(f"/api/admin/variants/{vid}", json={"volume_ml": None}, headers=h)
    assert r.status_code == 422

    # A bag has no volume: one variant, or a variant per colour.
    bag = new_product(client, h, db, section(tree, "Аксессуары"))
    r = add_variant(client, h, bag)
    assert r.status_code == 201, r.text
    assert (r.json()["volume_ml"], r.json()["option"]) == (None, "")
    plain = r.json()["id"]
    assert add_variant(client, h, bag).status_code == 409
    r = client.patch(f"/api/admin/variants/{plain}", json={"option": "  Чёрная  "}, headers=h)
    assert r.status_code == 200 and r.json()["option"] == "Чёрная"
    assert add_variant(client, h, bag, option="Бежевая").status_code == 201
    r = add_variant(client, h, bag, option="чёрная")
    assert r.status_code == 409 and "чёрная" in r.json()["detail"]
    # No testers of bags.
    r = add_variant(client, h, bag, option="Красная", is_tester=True)
    assert r.status_code == 422
    # A product made with its variants at once is checked the same way.
    brand_id = db.scalar(select(Brand.id))
    r = client.post(
        "/api/admin/products",
        json={
            "brand_id": brand_id,
            "name": "Сумка",
            "category_id": section(tree, "Аксессуары"),
            "variants": [{"retail_price": 5000, "option": "S"}, {"retail_price": 6000}],
        },
        headers=h,
    )
    assert r.status_code == 201, r.text
    assert sorted(v["option"] for v in r.json()["variants"]) == ["", "S"]

    # The product says its kind, and moving it to another section changes it.
    assert client.get(f"/api/admin/products/{bag}", headers=h).json()["kind"] == "accessories"
    r = client.patch(
        f"/api/admin/products/{perfume}",
        json={"category_id": section(tree, "Аксессуары")},
        headers=h,
    )
    assert r.json()["kind"] == "accessories"

    # Cosmetics: a volume or not; a cream in ml, a powder by its shade.
    cream = new_product(client, h, db, section(tree, "Уход за лицом / Кремы"), "Крем")
    r = add_variant(client, h, cream, volume_ml=50)
    assert r.status_code == 201
    r = client.patch(f"/api/admin/variants/{r.json()['id']}", json={"volume_ml": None}, headers=h)
    assert r.status_code == 200 and r.json()["volume_ml"] is None
    # A tester must say of what.
    r = add_variant(client, h, cream, is_tester=True)
    assert r.status_code == 422
    assert add_variant(client, h, cream, option="02", is_tester=True).status_code == 201


def test_shop_and_orders_name_variants_by_option(client, auth, db, tree):
    h = auth(UserRole.admin)
    bag = new_product(client, h, db, section(tree, "Аксессуары"))
    black = add_variant(client, h, bag, option="Чёрная").json()["id"]
    add_variant(client, h, bag, option="Бежевая", retail_price=9500)

    item = client.get("/api/products", params={"q": "Косметичка"}).json()["items"][0]
    assert item["kind"] == "accessories"
    # Installed apps read `volumes` as numbers: a bag has none, its options are apart.
    assert item["volumes"] == [] and item["options"] == ["Бежевая", "Чёрная"]
    variants = client.get(f"/api/products/{bag}").json()["variants"]
    assert [(v["volume_ml"], v["option"]) for v in variants] == [
        (None, "Бежевая"),
        (None, "Чёрная"),
    ]

    quote = client.post("/api/cart/quote", json={"items": [{"variant_id": black, "quantity": 1}]})
    assert quote.json()["lines"][0]["option"] == "Чёрная"
    r = client.post(
        "/api/orders", json={**CHECKOUT, "items": [{"variant_id": black, "quantity": 2}]}
    )
    assert r.status_code == 201, r.text
    line = r.json()["items"][0]
    assert (line["volume_ml"], line["option"]) == (None, "Чёрная")
    stored = db.scalar(select(OrderItem))
    assert stored.label == "Косметичка, Чёрная"
    # The variant can be renamed later: the order keeps what was bought.
    client.patch(f"/api/admin/variants/{black}", json={"option": "Графит"}, headers=h)
    db.expire_all()
    assert db.scalar(select(OrderItem)).option == "Чёрная"


def xlsx(rows: list[list]) -> bytes:
    wb = Workbook()
    for row in rows:
        wb.active.append(row)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_import_and_export_of_options(client, auth, db, tree):
    h = auth(UserRole.admin)
    # fmt: off
    rows = [
        ["Бренд", "Название", "Раздел", "Объём", "Вариант", "Тестер", "Цена"],
        ["YSL", "Косметичка", "Аксессуары", None, None, None, 9000],
        ["Dior", "Сумка", "Аксессуары", None, "Чёрная", None, 15000],
        ["Dior", "Сумка", "Аксессуары", None, "Бежевая", None, 15000],
        ["Dior", "Сумка", "Аксессуары", None, "Красная", "да", 12000],
        ["Chanel", "Coco", "Парфюмерия", None, "Чёрная", None, 50000],
        ["Chanel", "Coco", "Парфюмерия", None, None, None, None],
    ]
    # fmt: on
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("c.xlsx", xlsx(rows), "application/octet-stream")},
        headers=h,
    )
    report = r.json()
    assert report["variants_created"] == 3, report
    errors = [(e["row"], e["error"]) for e in report["errors"]]
    assert errors == [
        (5, "Красная, тестер: У аксессуаров не бывает тестеров"),
        (6, "Чёрная: Укажите объём, мл: у парфюмерии он обязателен"),
    ]
    stored = {(v.product.name, v.volume_ml, v.option) for v in db.scalars(select(ProductVariant))}
    assert stored == {
        ("Косметичка", None, ""),
        ("Сумка", None, "Чёрная"),
        ("Сумка", None, "Бежевая"),
    }

    # Exported and imported back, nothing changes.
    exported = client.get("/api/admin/products/export", headers=h).content
    ws = load_workbook(BytesIO(exported)).active
    header = [c.value for c in ws[1]]
    assert "Вариант" in header
    r = client.post(
        "/api/admin/import/catalog",
        files={"file": ("back.xlsx", exported, "application/octet-stream")},
        headers=h,
    )
    back = r.json()
    assert back["errors"] == [], back["errors"]
    assert (back["variants_created"], back["variants_updated"]) == (0, 0)


def test_old_apps_send_an_empty_volume_as_zero(client, auth, db, tree):
    """The 1.0.0 app sends Number("") = 0 for a blank volume: that is «no volume», not an error."""
    h = auth(UserRole.admin)
    bag = new_product(client, h, db, section(tree, "Аксессуары"))
    r = add_variant(client, h, bag, volume_ml=0)
    assert r.status_code == 201 and r.json()["volume_ml"] is None

    cosmetics = new_product(client, h, db, section(tree, "Уход за лицом / Кремы"), "Крем")
    vid = add_variant(client, h, cosmetics, volume_ml=1).json()["id"]
    r = client.patch(f"/api/admin/variants/{vid}", json={"volume_ml": 0}, headers=h)
    assert r.status_code == 200 and r.json()["volume_ml"] is None

    # A perfume still needs its volume, with a message in Russian.
    perfume = new_product(client, h, db, section(tree, "Парфюмерия"), "Libre")
    pv = add_variant(client, h, perfume, volume_ml=50).json()["id"]
    r = client.patch(f"/api/admin/variants/{pv}", json={"volume_ml": 0}, headers=h)
    assert r.status_code == 422 and "объём" in r.json()["detail"]


def test_public_hides_perfume_fields_of_other_kinds(client, auth, db, tree):
    """A set kept its «EDC» and notes from its perfume days: customers must not see them."""
    h = auth(UserRole.admin)
    pid = new_product(client, h, db, section(tree, "Аксессуары"), "Набор")
    assert add_variant(client, h, pid).status_code == 201
    r = client.patch(
        f"/api/admin/products/{pid}",
        json={"type": "EDC", "longevity": "долго", "top_notes": "роза"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    detail = client.get(f"/api/products/{pid}").json()
    assert (detail["type"], detail["longevity"], detail["top_notes"]) == (None, None, None)
    item = client.get("/api/products", params={"q": "Набор"}).json()["items"][0]
    assert (item["type"], item["longevity"]) == (None, None)

    perfume = new_product(client, h, db, section(tree, "Парфюмерия"), "Libre")
    add_variant(client, h, perfume, volume_ml=50)
    client.patch(f"/api/admin/products/{perfume}", json={"type": "EDP"}, headers=h)
    assert client.get(f"/api/products/{perfume}").json()["type"] == "EDP"
