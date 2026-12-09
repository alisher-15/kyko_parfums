"""A product card made from a supplier's price list line (services/supplier_products.py)."""

from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models import Brand, Product, ProductVariant, SupplierLink, UserRole
from app.services.supplier_products import parse_line
from tests.test_suppliers import _upload, kanat_file, suppliers  # noqa: F401

BRANDS = [(1, "Chanel"), (2, "Tom Ford"), (3, "Maison Francis Kurkdjian")]


def test_a_line_is_read_into_a_card():
    p = parse_line("CHANEL Coco Mademoiselle L EdP 50", BRANDS)
    assert (p.brand, p.brand_id, p.name, p.type, p.volume_ml, p.tester) == (
        "Chanel",
        1,
        "Coco Mademoiselle",
        "EDP",
        50,
        False,
    )
    assert p.gender and p.gender.value == "female"
    p = parse_line("Tom Ford Lost Cherry EDP 50ml tester", BRANDS)
    assert (p.brand_id, p.name, p.type, p.volume_ml, p.tester) == (
        2,
        "Lost Cherry",
        "EDP",
        50,
        True,
    )
    p = parse_line("Maison Francis Kurkdjian Baccarat Rouge 540 Extrait 70 мл", BRANDS)
    assert (p.brand_id, p.name, p.type, p.volume_ml) == (3, "Baccarat Rouge 540", "Extrait", 70)
    # An unknown brand: its first word is suggested, the owner corrects it.
    p = parse_line("AFNAN 9 PM U EdP 100", BRANDS)
    assert (p.brand, p.brand_id, p.name, p.volume_ml) == ("Afnan", None, "9 PM", 100)
    assert p.gender and p.gender.value == "unisex"


@pytest.fixture
def owner(client, auth):
    return auth(UserRole.admin)


def _card(client, h, **body):
    return client.post("/api/admin/cards", json=body, headers=h)


def test_creating_a_card_from_a_line_links_and_prices_it_by_the_next_check(
    client,
    owner,
    db,
    suppliers,  # noqa: F811
):
    kanat = suppliers["kanat"]
    line = "AFNAN 9 PM U EdP 100"
    d = client.post("/api/admin/cards/draft", json={"line": line}, headers=owner).json()
    assert (d["brand"], d["name"], d["volume_ml"], d["type"]) == ("Afnan", "9 PM", 100, "EDP")
    assert d["product"] is None and d["variant_id"] is None
    # The list says the line is not matched.
    report = _upload(client, owner, kanat, kanat_file([(line, 13860)]))
    assert [u["line"] for u in report["unmatched"]] == [line]

    r = _card(
        client,
        owner,
        supplier_id=kanat.id,
        line=line,
        brand="Afnan",
        name="9 PM",
        type="EDP",
        gender="unisex",
        volume_ml=100,
        barcode="6290171002338",
    )
    assert r.status_code == 201, r.text
    made = r.json()
    assert made["product_created"] and made["brand_created"]
    variant = db.get(ProductVariant, made["variant_id"])
    # No price given: hidden until the owner prices it.
    assert variant.retail_price == 0 and not variant.is_active
    assert [b.code for b in variant.barcodes] == ["6290171002338"]
    assert db.scalar(select(SupplierLink).where(SupplierLink.variant_id == variant.id))
    # Checked again: the line is matched and the cost comes from the list.
    report = _upload(client, owner, kanat, kanat_file([(line, 13860)]))
    assert report["unmatched"] == [] and report["matched"] == 1
    _upload(client, owner, kanat, kanat_file([(line, 13860)]), apply=True)
    db.expire_all()
    assert db.get(ProductVariant, variant.id).cost_price == Decimal("13860.00")
    # Not on the site yet (no price), but in the admin list.
    assert client.get("/api/products", params={"q": "9 PM"}).json()["items"] == []
    listed = client.get("/api/admin/products", params={"q": "9 PM"}, headers=owner).json()
    assert listed["total"] == 1


def test_a_new_volume_goes_to_the_product_the_site_has(client, owner, db):
    brand = Brand(name="Creed")
    db.add(brand)
    db.commit()
    pid = client.post(
        "/api/admin/products",
        json={
            "brand_id": brand.id,
            "name": "Aventus",
            "type": "EDP",
            "variants": [{"volume_ml": 100, "retail_price": 90000}],
        },
        headers=owner,
    ).json()["id"]
    d = client.post(
        "/api/admin/cards/draft", json={"line": "CREED Aventus EdP 50"}, headers=owner
    ).json()
    assert d["product"]["product_id"] == pid and d["product"]["volumes"] == ["100 мл"]
    assert d["variant_id"] is None  # the product has no 50, a volume is to be added
    d = client.post(
        "/api/admin/cards/draft", json={"line": "CREED Aventus EdP 100"}, headers=owner
    ).json()
    assert d["variant_id"] is not None  # already there: link instead of create

    r = _card(
        client, owner, brand="creed", name="aventus", type="EDP", volume_ml=50, retail_price=60000
    )
    assert r.status_code == 201, r.text
    made = r.json()
    assert made["product_id"] == pid and not made["product_created"] and not made["brand_created"]
    assert db.get(ProductVariant, made["variant_id"]).is_active  # priced: shown
    assert len(db.scalars(select(Product)).all()) == 1
    # The same volume again is refused, naming it.
    r = _card(client, owner, brand="Creed", name="Aventus", type="EDP", volume_ml=50)
    assert r.status_code == 409 and "уже есть" in r.json()["detail"]


def test_a_taken_barcode_is_refused_and_named(client, owner, db):
    first = _card(client, owner, brand="Afnan", name="9 PM", volume_ml=100, barcode="6290171002338")
    assert first.status_code == 201
    r = _card(
        client, owner, brand="Afnan", name="9 PM Elixir", volume_ml=100, barcode="6290171002338"
    )
    assert r.status_code == 409 and "Afnan 9 PM" in r.json()["detail"]
    # Nothing was left behind by the refused one.
    assert db.scalar(select(Product).where(Product.name == "9 PM Elixir")) is None
    d = client.post(
        "/api/admin/cards/draft",
        json={"line": "AFNAN 9 PM Elixir", "barcode": "6290171002338"},
        headers=owner,
    ).json()
    assert d["barcode_owner"] and d["variant_id"] == first.json()["variant_id"]


def test_a_card_can_be_taken_back_until_something_uses_it(client, owner, db, suppliers):  # noqa: F811
    r = _card(
        client,
        owner,
        supplier_id=suppliers["kanat"].id,
        line="AFNAN 9 PM U EdP 100",
        brand="Afnan",
        name="9 PM",
        volume_ml=100,
    ).json()
    url = f"/api/admin/cards/{r['variant_id']}?product_created=true&brand_created=true"
    assert client.delete(url, headers=owner).status_code == 204
    db.expire_all()
    assert db.scalar(select(Product).where(Product.name == "9 PM")) is None
    assert db.scalar(select(Brand).where(Brand.name == "Afnan")) is None
    assert db.scalar(select(SupplierLink)) is None
    # With stock it stays.
    r = _card(client, owner, brand="Afnan", name="9 PM", volume_ml=100).json()
    v = db.get(ProductVariant, r["variant_id"])
    v.stock = 3
    db.commit()
    assert client.delete(f"/api/admin/cards/{r['variant_id']}", headers=owner).status_code == 409


def test_cards_are_the_owners_alone(client, auth):
    h = auth(UserRole.warehouse)
    assert client.post("/api/admin/cards/draft", json={"line": "X"}, headers=h).status_code == 403
    assert _card(client, h, brand="A", name="B", volume_ml=10).status_code == 403
