"""The catalog tree: sections («Парфюмерия», «Наборы», «Макияж», …), their groups and the
home page's tiles."""

from decimal import Decimal
from io import BytesIO

import pytest
from openpyxl import Workbook
from sqlalchemy import select, text

from app.models import Brand, Category, Product, ProductVariant, UserRole
from app.services import categories


@pytest.fixture
def tree(db):
    return categories.load_tree(db)


def node(tree, path: str) -> Category:
    found = categories.find(tree, path)
    assert found is not None, path
    return found


def add_product(db, brand: str, name: str, section: Category | None, price=1000, **kw):
    b = db.scalar(select(Brand).where(Brand.name == brand)) or Brand(name=brand)
    p = Product(brand=b, name=name, catalog_category=section, **kw)
    p.variants = [ProductVariant(volume_ml=50, retail_price=Decimal(price), stock=5)]
    db.add(p)
    db.commit()
    return p


def names(page: dict) -> list[str]:
    return sorted(i["name"] for i in page["items"])


def test_public_tree_counts_products_in_each_section(client, db, tree):
    perfume = node(tree, "Парфюмерия")
    lips = node(tree, "Макияж / Губы")
    add_product(db, "Chanel", "Coco", perfume, type="EDP")
    add_product(db, "MAC", "Ruby Woo", lips)
    add_product(db, "MAC", "Hidden", lips, is_active=False)

    rows = client.get("/api/categories").json()
    by_name = {(r["parent_id"] is None, r["name"]): r for r in rows}
    # Sections come in their order, each followed by its groups; empty ones are left out.
    assert [r["name"] for r in rows] == ["Парфюмерия", "Макияж", "Губы"]
    assert rows[2]["parent_id"] == rows[1]["id"]
    assert by_name[(True, "Парфюмерия")]["kind"] == "perfume"
    assert by_name[(True, "Макияж")]["kind"] == "cosmetics"
    # A section counts the active products of its groups.
    assert by_name[(True, "Макияж")]["product_count"] == 1
    assert by_name[(False, "Губы")]["product_count"] == 1


def test_a_section_shows_the_products_of_all_its_groups(client, db, tree):
    add_product(db, "Chanel", "Coco", node(tree, "Парфюмерия"), type="EDP")
    add_product(db, "MAC", "Ruby Woo", node(tree, "Макияж / Губы"))
    add_product(db, "Maybelline", "Lash", node(tree, "Макияж / Глаза"))

    makeup = node(tree, "Макияж").id
    lips = node(tree, "Макияж / Губы").id
    assert names(client.get("/api/products", params={"category_id": makeup}).json()) == [
        "Lash",
        "Ruby Woo",
    ]
    assert names(client.get("/api/products", params={"category_id": lips}).json()) == ["Ruby Woo"]
    assert len(client.get("/api/products").json()["items"]) == 3

    # Filters only offer what the section has.
    f = client.get("/api/filters", params={"category_id": makeup}).json()
    assert sorted(b["name"] for b in f["brands"]) == ["MAC", "Maybelline"]
    assert f["types"] == []
    assert client.get("/api/filters").json()["types"] == ["EDP"]


def test_products_say_what_they_are_and_where(client, db, tree):
    lips = node(tree, "Макияж / Губы")
    lipstick = add_product(db, "MAC", "Ruby Woo", lips)
    perfume = add_product(
        db, "Chanel", "Coco", node(tree, "Парфюмерия"), type="EDP", category="Шипровые"
    )
    unplaced = add_product(db, "Dior", "Sauvage", None, type="EDT")

    d = client.get(f"/api/products/{lipstick.id}").json()
    assert (d["kind"], d["category_id"]) == ("cosmetics", lips.id)
    assert [c["name"] for c in d["category_path"]] == ["Макияж", "Губы"]

    # «category» stays the olfactory group: installed apps read it so.
    d = client.get(f"/api/products/{perfume.id}").json()
    assert (d["kind"], d["category"]) == ("perfume", "Шипровые")
    assert [c["name"] for c in d["category_path"]] == ["Парфюмерия"]

    # Not placed yet: the perfumes the shop started with.
    d = client.get(f"/api/products/{unplaced.id}").json()
    assert (d["kind"], d["category_id"], d["category_path"]) == ("perfume", None, [])

    items = {i["name"]: i for i in client.get("/api/products").json()["items"]}
    assert (items["Ruby Woo"]["kind"], items["Ruby Woo"]["category_id"]) == ("cosmetics", lips.id)


def test_admin_builds_the_tree(client, auth, db, tree):
    h = auth(UserRole.admin)
    makeup = node(tree, "Макияж").id

    # A new section chooses its kind; a group takes its section's.
    rows = client.post(
        "/api/admin/categories", json={"name": "Нишевая парфюмерия", "kind": "perfume"}, headers=h
    ).json()
    niche = next(r for r in rows if r["name"] == "Нишевая парфюмерия")
    assert (niche["parent_id"], niche["kind"]) == (None, "perfume")
    assert rows[-1]["id"] == niche["id"]  # added at the end

    lips = node(tree, "Макияж / Губы").id
    rows = client.post(
        "/api/admin/categories",
        json={"name": "Помада", "parent_id": lips, "kind": "perfume"},
        headers=h,
    ).json()
    lipstick = next(r for r in rows if r["name"] == "Помада")
    assert (lipstick["parent_id"], lipstick["kind"]) == (lips, "cosmetics")

    # Three levels at most: section, group, kind.
    r = client.post(
        "/api/admin/categories", json={"name": "Матовая", "parent_id": lipstick["id"]}, headers=h
    )
    assert r.status_code == 422
    assert "Не больше 3 уровней" in r.json()["detail"]

    # Names are unique among siblings, whatever the case; other sections may reuse them.
    r = client.post("/api/admin/categories", json={"name": "губы", "parent_id": makeup}, headers=h)
    assert r.status_code == 409
    assert r.json()["detail"] == "Такой раздел здесь уже есть"
    r = client.post(
        "/api/admin/categories", json={"name": "Губы", "parent_id": niche["id"]}, headers=h
    )
    assert r.status_code == 201

    # Rename.
    rows = client.patch(
        f"/api/admin/categories/{lipstick['id']}", json={"name": "Помады"}, headers=h
    ).json()
    assert any(r["name"] == "Помады" for r in rows)


def test_moving_keeps_the_tree_sound(client, auth, db, tree):
    h = auth(UserRole.admin)
    makeup = node(tree, "Макияж")
    lips = node(tree, "Макияж / Губы")
    face_care = node(tree, "Уход за лицом")
    client.post("/api/admin/categories", json={"name": "Помада", "parent_id": lips.id}, headers=h)

    # A group moved to a perfume section becomes a perfume group, with its subtree.
    perfume = node(tree, "Парфюмерия")
    r = client.patch(f"/api/admin/categories/{lips.id}", json={"parent_id": perfume.id}, headers=h)
    assert r.status_code == 200, r.text
    moved = {x["name"]: x for x in r.json() if x["parent_id"] in (perfume.id, lips.id)}
    assert (moved["Губы"]["kind"], moved["Помада"]["kind"]) == ("perfume", "perfume")

    # Not into itself or its own subtree; not deeper than three levels.
    r = client.patch(f"/api/admin/categories/{makeup.id}", json={"parent_id": makeup.id}, headers=h)
    assert r.status_code == 422
    r = client.patch(f"/api/admin/categories/{perfume.id}", json={"parent_id": lips.id}, headers=h)
    assert r.status_code == 422
    r = client.patch(
        f"/api/admin/categories/{lips.id}",
        json={"parent_id": node(tree, "Уход за лицом / Кремы").id},
        headers=h,
    )
    assert r.status_code == 422
    assert "Не больше 3 уровней" in r.json()["detail"]

    # A group becomes a section; a section's kind goes down to its groups.
    r = client.patch(f"/api/admin/categories/{lips.id}", json={"parent_id": None}, headers=h)
    assert next(x for x in r.json() if x["id"] == lips.id)["parent_id"] is None
    r = client.patch(f"/api/admin/categories/{lips.id}", json={"kind": "cosmetics"}, headers=h)
    assert {x["kind"] for x in r.json() if x["id"] == lips.id or x["parent_id"] == lips.id} == {
        "cosmetics"
    }
    # Only a section has its own kind.
    serums = node(tree, "Уход за лицом / Сыворотки")
    r = client.patch(f"/api/admin/categories/{serums.id}", json={"kind": "perfume"}, headers=h)
    assert r.status_code == 422
    assert face_care.kind.value == "cosmetics"


def test_order_among_siblings(client, auth, db, tree):
    h = auth(UserRole.admin)
    makeup = node(tree, "Макияж")

    def groups(rows):
        return [r["name"] for r in rows if r["parent_id"] == makeup.id]

    lips = node(tree, "Макияж / Губы")
    rows = client.post(f"/api/admin/categories/{lips.id}/move?direction=up", headers=h).json()
    assert groups(rows) == ["Лицо", "Губы", "Глаза", "Брови", "Ногти"]
    face = node(tree, "Макияж / Лицо")
    rows = client.post(f"/api/admin/categories/{face.id}/move?direction=up", headers=h).json()
    assert groups(rows)[0] == "Лицо"  # already first
    client.post(f"/api/admin/categories/{makeup.id}/move?direction=up", headers=h)
    rows = client.post(f"/api/admin/categories/{makeup.id}/move?direction=up", headers=h).json()
    assert [r["name"] for r in rows if r["parent_id"] is None][:3] == [
        "Макияж",
        "Парфюмерия",
        "Наборы",
    ]
    # The shop's tiles follow.
    add_product(db, "Chanel", "Coco", node(tree, "Парфюмерия"))
    add_product(db, "MAC", "Ruby Woo", lips)
    public = client.get("/api/categories").json()
    assert [r["name"] for r in public if r["parent_id"] is None][:2] == ["Макияж", "Парфюмерия"]


def test_delete_only_empty_categories(client, auth, db, tree):
    h = auth(UserRole.admin)
    makeup = node(tree, "Макияж")
    lips = node(tree, "Макияж / Губы")
    add_product(db, "MAC", "Ruby Woo", lips)

    r = client.delete(f"/api/admin/categories/{makeup.id}", headers=h)
    assert r.status_code == 409
    assert "группы" in r.json()["detail"]
    r = client.delete(f"/api/admin/categories/{lips.id}", headers=h)
    assert r.status_code == 409
    assert "товары" in r.json()["detail"]
    nails = node(tree, "Макияж / Ногти")
    assert client.delete(f"/api/admin/categories/{nails.id}", headers=h).status_code == 204
    rows = client.get("/api/admin/categories", headers=h).json()
    lips_row = next(r for r in rows if r["id"] == lips.id)
    assert (lips_row["product_count"], lips_row["own_product_count"]) == (1, 1)
    assert next(r for r in rows if r["id"] == makeup.id)["own_product_count"] == 0
    assert all(r["name"] != "Ногти" for r in rows)


def test_admin_places_products(client, auth, db, tree):
    h = auth(UserRole.admin)
    brand = Brand(name="MAC")
    db.add(brand)
    db.commit()
    lips = node(tree, "Макияж / Губы")
    r = client.post(
        "/api/admin/products",
        json={"brand_id": brand.id, "name": "Ruby Woo", "category_id": lips.id},
        headers=h,
    )
    assert r.status_code == 201, r.text
    pid = r.json()["id"]
    assert r.json()["category_id"] == lips.id

    eyes = node(tree, "Макияж / Глаза")
    r = client.patch(f"/api/admin/products/{pid}", json={"category_id": eyes.id}, headers=h)
    assert r.json()["category_id"] == eyes.id
    r = client.patch(f"/api/admin/products/{pid}", json={"category_id": 99999}, headers=h)
    assert r.status_code == 422
    r = client.post(
        "/api/admin/products",
        json={"brand_id": brand.id, "name": "X", "category_id": 99999},
        headers=h,
    )
    assert r.status_code == 422

    # An app from before the tree sends no category: the product is a perfume.
    r = client.post("/api/admin/products", json={"brand_id": brand.id, "name": "Old"}, headers=h)
    assert r.json()["category_id"] == node(tree, "Парфюмерия").id
    # Sending null doesn't take a product out of the tree.
    r = client.patch(f"/api/admin/products/{pid}", json={"category_id": None}, headers=h)
    assert r.json()["category_id"] == eyes.id

    # The products list filters by a section with its groups, or by «not placed» (0).
    add_product(db, "Chanel", "Coco", node(tree, "Парфюмерия"))
    add_product(db, "Dior", "Sauvage", None)
    makeup = node(tree, "Макияж").id

    def listed(category_id):
        params = {"category_id": category_id}
        r = client.get("/api/admin/products", params=params, headers=h).json()
        return sorted(p["name"] for p in r["items"])

    assert listed(makeup) == ["Ruby Woo"]
    assert listed(0) == ["Sauvage"]


def test_admin_only(client, auth, tree):
    for headers in ({}, auth(UserRole.retail), auth(UserRole.wholesale)):
        assert client.get("/api/admin/categories", headers=headers).status_code in (401, 403)
        r = client.post("/api/admin/categories", json={"name": "X"}, headers=headers)
        assert r.status_code in (401, 403)


def xlsx(rows: list[list]) -> bytes:
    wb = Workbook()
    for row in rows:
        wb.active.append(row)
    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_import_places_products_by_section(client, auth, db, tree):
    h = auth(UserRole.admin)
    content = xlsx(
        [
            ["Бренд", "Название", "Раздел", "Объём", "Цена"],
            ["MAC", "Ruby Woo", "Макияж / Губы", 3, 12000],
            ["Clinique", "Moisture Surge", "Кремы", 50, 24000],  # the only «Кремы» in the tree
            ["Kérastase", "Bain", "Маски", 250, 21000],  # «Маски»: face care and hair care
            ["X", "Y", "Нет такого", 50, 1000],
            ["Chanel", "Coco", "", 50, 72000],  # no section: a perfume
        ]
    )

    def run():
        return client.post(
            "/api/admin/import/catalog",
            files={"file": ("c.xlsx", content, "application/octet-stream")},
            headers=h,
        ).json()

    report = run()
    assert report["products_created"] == 3
    errors = {e["row"]: e["error"] for e in report["errors"]}
    assert set(errors) == {4, 5}
    assert "раздел «Маски» не найден" in errors[4]
    assert "раздел «Нет такого» не найден" in errors[5]
    placed = {p.name: tree.full_name(p.category_id) for p in db.scalars(select(Product))}
    assert placed == {
        "Ruby Woo": "Макияж / Губы",
        "Moisture Surge": "Уход за лицом / Кремы",
        "Coco": "Парфюмерия",
    }

    # Moving a product with the file: the new section wins; an empty cell keeps the old one.
    content = xlsx(
        [
            ["Бренд", "Название", "Раздел"],
            ["MAC", "Ruby Woo", "Макияж / Лицо"],
            ["Clinique", "Moisture Surge", ""],
        ]
    )
    report = run()
    assert report["products_updated"] == 1
    db.expire_all()
    placed = {p.name: tree.full_name(p.category_id) for p in db.scalars(select(Product))}
    assert placed["Ruby Woo"] == "Макияж / Лицо"
    assert placed["Moisture Surge"] == "Уход за лицом / Кремы"


def test_tiles_have_a_picture(client, auth, db, tree):
    """A section's tile shows the picture set in the admin panel, else a photo of its products."""
    h = auth(UserRole.admin)
    perfume = node(tree, "Парфюмерия")
    lips = node(tree, "Макияж / Губы")
    add_product(db, "Chanel", "Coco", perfume, image_url="/bottles/coco.jpg")
    add_product(db, "MAC", "Ruby Woo", lips)  # no photo
    add_product(db, "MAC", "Velvet", lips, image_url="/bottles/velvet.jpg")

    tiles = {r["name"]: r["image_url"] for r in client.get("/api/categories").json()}
    assert tiles == {
        "Парфюмерия": "/bottles/coco.jpg",
        "Макияж": "/bottles/velvet.jpg",
        "Губы": "/bottles/velvet.jpg",
    }

    rows = client.patch(
        f"/api/admin/categories/{perfume.id}", json={"image_url": "/media/perfume.png"}, headers=h
    ).json()
    assert next(r for r in rows if r["id"] == perfume.id)["image_url"] == "/media/perfume.png"
    tiles = {r["name"]: r["image_url"] for r in client.get("/api/categories").json()}
    assert tiles["Парфюмерия"] == "/media/perfume.png"
    # Removing it brings the products' photo back.
    client.patch(f"/api/admin/categories/{perfume.id}", json={"image_url": None}, headers=h)
    tiles = {r["name"]: r["image_url"] for r in client.get("/api/categories").json()}
    assert tiles["Парфюмерия"] == "/bottles/coco.jpg"


@pytest.mark.parametrize(
    ("name", "is_set"),
    [
        ("Bleu De Chanel Set", True),
        ("Le Male Set", True),
        ("Supremacy Silver Set", True),
        ("Подарочный набор", True),
        ("Наборы для путешествий", True),
        ("Sunset Boulevard", False),
        ("Settebello", False),
        ("Sauvage", False),
    ],
)
def test_migration_puts_sets_into_sets(db, name, is_set):
    """Migration 0022 sends existing products with «set» or «набор» in the name to «Наборы»."""
    found = db.execute(text("SELECT :name ~* '\\m(set\\M|набор)'"), {"name": name}).scalar_one()
    assert found is is_set


def test_move_all_products_of_a_section_and_its_groups(client, auth, db, tree):
    h = auth(UserRole.admin)
    makeup = node(tree, "Макияж")
    lips = node(tree, "Макияж / Губы")
    eyes = node(tree, "Макияж / Глаза")
    face = node(tree, "Уход за лицом")
    add_product(db, "MAC", "Ruby Woo", lips)
    add_product(db, "MAC", "Hidden", eyes, is_active=False)
    add_product(db, "MAC", "Own", makeup)
    add_product(db, "Chanel", "Coco", node(tree, "Парфюмерия"), type="EDP")

    url = f"/api/admin/categories/{makeup.id}/move-products"
    # Not into itself or one of its groups, and not to a node that doesn't exist.
    for target in (makeup.id, lips.id):
        r = client.post(url, json={"target_id": target}, headers=h)
        assert r.status_code == 422, r.text
    assert client.post(url, json={"target_id": 99999}, headers=h).status_code == 404
    r = client.post(
        "/api/admin/categories/99999/move-products", json={"target_id": face.id}, headers=h
    )
    assert r.status_code == 404

    r = client.post(url, json={"target_id": face.id}, headers=h)
    assert r.status_code == 200, r.text
    rows = {row["id"]: row for row in r.json()}
    # Hidden products move too; the perfume stays where it is.
    assert rows[makeup.id]["product_count"] == 0
    assert rows[face.id]["own_product_count"] == 3
    assert rows[node(tree, "Парфюмерия").id]["product_count"] == 1
    db.expire_all()
    moved = db.scalars(select(Product).where(Product.brand.has(Brand.name == "MAC"))).all()
    assert {p.category_id for p in moved} == {face.id}
    # Now the section can be emptied and deleted, groups first.
    for child in (n for n in categories.load_tree(db).children.get(makeup.id, [])):
        assert client.delete(f"/api/admin/categories/{child.id}", headers=h).status_code == 204
    assert client.delete(f"/api/admin/categories/{makeup.id}", headers=h).status_code == 204

    # A group's products can go up to its own section (it is not inside the group).
    tree2 = categories.load_tree(db)
    body = node(tree2, "Уход за телом")
    hands = node(tree2, "Уход за телом / Для рук")
    add_product(db, "Nivea", "Hand", hands)
    r = client.post(
        f"/api/admin/categories/{hands.id}/move-products", json={"target_id": body.id}, headers=h
    )
    assert r.status_code == 200
    assert {row["id"]: row for row in r.json()}[body.id]["own_product_count"] == 1


def test_moving_products_is_the_owners(client, auth, db, tree):
    lips = node(tree, "Макияж / Губы")
    face = node(tree, "Уход за лицом")
    add_product(db, "MAC", "Ruby Woo", lips)
    url = f"/api/admin/categories/{lips.id}/move-products"
    for role in (UserRole.retail, UserRole.cashier, UserRole.warehouse):
        r = client.post(url, json={"target_id": face.id}, headers=auth(role))
        assert r.status_code in (401, 403)
    assert client.post(url, json={"target_id": face.id}).status_code == 401
    db.expire_all()
    assert db.scalar(select(Product.category_id).where(Product.name == "Ruby Woo")) == lips.id


def test_olfactory_groups_with_counts(client, auth, db, tree):
    perfume = node(tree, "Парфюмерия")
    add_product(db, "Chanel", "A", perfume, category="Цветочные", longevity="Стойкий")
    add_product(db, "Chanel", "B", perfume, category="Цветочные", longevity="Стойкий")
    add_product(db, "Dior", "C", perfume, category="Древесные", longevity="Средняя")
    add_product(db, "Dior", "D", perfume, category="Восточные", is_active=False)
    add_product(db, "Dior", "E", perfume, category="")

    f = client.get("/api/filters").json()
    # The old list stays as installed apps read it: names in alphabetical order.
    assert f["categories"] == ["Древесные", "Цветочные"]
    assert f["category_counts"] == [
        {"name": "Цветочные", "count": 2},
        {"name": "Древесные", "count": 1},
    ]
    # Within a section that has none, nothing.
    lips = node(tree, "Макияж / Губы")
    assert (
        client.get("/api/filters", params={"category_id": lips.id}).json()["category_counts"] == []
    )
    # The catalog filters by a group.
    r = client.get("/api/products", params={"category": "Древесные"}).json()
    assert names(r) == ["C"]

    # The product form's suggestions: hidden products count, empty strings don't.
    h = auth(UserRole.admin)
    v = client.get("/api/admin/products/field-values", headers=h)
    assert v.status_code == 200, v.text
    assert v.json() == {
        "groups": [
            {"name": "Цветочные", "count": 2},
            {"name": "Восточные", "count": 1},
            {"name": "Древесные", "count": 1},
        ],
        "longevity": [{"name": "Стойкий", "count": 2}, {"name": "Средняя", "count": 1}],
    }
    for role in (UserRole.retail, UserRole.cashier):
        r = client.get("/api/admin/products/field-values", headers=auth(role))
        assert r.status_code in (401, 403)


def test_groups_are_trimmed_and_belong_to_perfumes(client, auth, db, tree):
    perfume = node(tree, "Парфюмерия")
    lips = node(tree, "Макияж / Губы")
    add_product(db, "Chanel", "A", perfume, category="Цветочные", longevity="Стойкий")
    add_product(db, "Chanel", "B", perfume, category="Цветочные ", longevity=" Стойкий")
    add_product(db, "Dior", "C", None, category="  ")
    # A lipstick moved out of the perfumes keeps its old group, which its page doesn't show.
    add_product(db, "MAC", "D", lips, category="Древесные", longevity="Средняя")

    # One «Цветочные», no blank chip, no group of a lipstick.
    f = client.get("/api/filters").json()
    assert f["category_counts"] == [{"name": "Цветочные", "count": 2}]
    r = client.get("/api/products", params={"category": "Цветочные"}).json()
    assert names(r) == ["A", "B"]
    assert names(client.get("/api/products", params={"category": "Древесные"}).json()) == []
    v = client.get("/api/admin/products/field-values", headers=auth(UserRole.admin)).json()
    assert v == {
        "groups": [{"name": "Цветочные", "count": 2}],
        "longevity": [{"name": "Стойкий", "count": 2}],
    }


def test_product_form_trims_group_and_longevity(client, auth, tree):
    h = auth(UserRole.admin)
    brand = client.post("/api/admin/brands", json={"name": "Trim House"}, headers=h).json()["id"]
    r = client.post(
        "/api/admin/products",
        json={"brand_id": brand, "name": "Trim", "category": " Цветочные ", "longevity": " "},
        headers=h,
    )
    assert r.status_code == 201, r.text
    assert (r.json()["category"], r.json()["longevity"]) == ("Цветочные", None)
    r = client.patch(
        f"/api/admin/products/{r.json()['id']}", json={"category": "Древесные  "}, headers=h
    )
    assert r.json()["category"] == "Древесные"


def test_admin_brand_counts_within_a_section(client, auth, db, tree):
    perfume = node(tree, "Парфюмерия")
    makeup = node(tree, "Макияж")
    lips = node(tree, "Макияж / Губы")
    add_product(db, "Chanel", "No 5", perfume)
    add_product(db, "Chanel", "Rouge", lips, is_active=False)
    add_product(db, "MAC", "Ruby Woo", lips)
    add_product(db, "MAC", "Loose", None)
    h = auth(UserRole.admin)

    def counts(**params):
        rows = client.get("/api/admin/brands", params=params, headers=h).json()
        return {b["name"]: b["product_count"] for b in rows}

    assert counts() == {"Chanel": 2, "MAC": 2}
    # A section counts its groups' products (hidden ones too); every brand is still listed.
    assert counts(category_id=makeup.id) == {"Chanel": 1, "MAC": 1}
    assert counts(category_id=perfume.id) == {"Chanel": 1, "MAC": 0}
    # 0: products not placed in a section; an unknown node: nothing.
    assert counts(category_id=0) == {"Chanel": 0, "MAC": 1}
    assert counts(category_id=999999) == {"Chanel": 0, "MAC": 0}
    assert counts(category_id=makeup.id, q="ma") == {"MAC": 1}
