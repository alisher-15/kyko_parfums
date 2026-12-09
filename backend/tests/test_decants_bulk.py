"""Hidden decants for the whole catalog: `create-decants`, and the rule that a decant is shown
only with a price and its own «Показывать на сайте» tick (is_active)."""

import pytest
from sqlalchemy import select

from app import cli
from app.models import Brand, PricingSettings, Product, ProductVariant, UserRole
from app.services import categories, decants

CHECKOUT = {
    "contact_name": "Анна",
    "contact_phone": "+7 700 123 45 67",
    "delivery_city": "Алматы",
    "delivery_address": "ул. Абая, 1",
}


@pytest.fixture
def shop(client, auth, db):
    h = auth(UserRole.admin)
    tree = categories.load_tree(db)
    brand = Brand(name="Creed")
    db.add(brand)
    db.commit()

    def make(name, section, variants):
        return client.post(
            "/api/admin/products",
            json={
                "brand_id": brand.id,
                "name": name,
                "category_id": categories.find(tree, section).id,
                "variants": variants,
            },
            headers=h,
        ).json()["id"]

    aventus = make("Aventus", "Парфюмерия", [{"volume_ml": 100, "retail_price": 90000, "stock": 5}])
    # One size already there, with a price and shown.
    irish = make(
        "Irish Tweed",
        "Парфюмерия",
        [
            {"volume_ml": 100, "retail_price": 80000, "stock": 5},
            {"volume_ml": 5, "retail_price": 4000, "stock": 9, "is_decant": True},
        ],
    )
    bag = make("Сумка", "Аксессуары", [{"option": "S", "retail_price": 5000}])
    # A new perfume gets hidden decants at once; the bulk command is for the catalog from before.
    for v in db.scalars(
        select(ProductVariant).where(
            ProductVariant.is_decant, ProductVariant.retail_price == 0, ~ProductVariant.is_active
        )
    ):
        db.delete(v)
    db.commit()
    return {"h": h, "aventus": aventus, "irish": irish, "bag": bag}


def decant_rows(db, pid):
    return db.scalars(
        select(ProductVariant)
        .where(ProductVariant.product_id == pid, ProductVariant.is_decant)
        .order_by(ProductVariant.volume_ml)
    ).all()


def test_dry_run_writes_nothing(db, shop):
    found = decants.create_missing(db)
    db.rollback()
    assert found["created"] == {3: 2, 5: 1, 10: 2}
    assert found["already"] == 1 and found["not_perfume"] == 1
    assert len(found["samples"]) == 5
    assert decant_rows(db, shop["aventus"]) == []


def test_apply_makes_hidden_unpriced_decants_once(db, shop):
    decants.create_missing(db, apply=True)
    db.commit()
    made = decant_rows(db, shop["aventus"])
    assert [v.volume_ml for v in made] == [3, 5, 10]
    assert all(
        not v.is_active and v.retail_price == 0 and v.stock == 0 and v.sku is None for v in made
    )
    assert all(not v.is_tester and v.option == "" for v in made)
    # The decant that was there is untouched; the bag got none.
    irish = decant_rows(db, shop["irish"])
    assert [v.volume_ml for v in irish] == [3, 5, 10]
    five = next(v for v in irish if v.volume_ml == 5)
    assert five.is_active and five.retail_price == 4000 and five.stock == 9
    assert decant_rows(db, shop["bag"]) == []
    # Again: nothing to do.
    again = decants.create_missing(db, apply=True)
    assert sum(again["created"].values()) == 0


def test_a_pilot_touches_one_product(db, shop):
    only = {p.id for p in decants.find_products(db, "creed aventus")}
    assert only == {shop["aventus"]}
    decants.create_missing(db, apply=True, only=only)
    db.commit()
    assert len(decant_rows(db, shop["aventus"])) == 3
    assert len(decant_rows(db, shop["irish"])) == 1
    assert [p.id for p in decants.find_products(db, str(shop["irish"]))] == [shop["irish"]]


def test_cli_dry_run_and_apply(db, shop, capsys):
    assert cli.create_decants(False) == 0
    out = capsys.readouterr().out
    assert "Dry run" in out and "3 мл: 2, 5 мл: 1, 10 мл: 2" in out
    db.expire_all()
    assert decant_rows(db, shop["aventus"]) == []
    assert cli.create_decants(True, "creed aventus") == 0
    db.expire_all()
    assert len(decant_rows(db, shop["aventus"])) == 3
    assert len(decant_rows(db, shop["irish"])) == 1
    assert cli.create_decants(False, "creed") == 1  # two products match: refused


def test_hidden_decants_are_not_seen_or_sold(client, db, shop):
    decants.create_missing(db, apply=True)
    db.get(PricingSettings, 1).show_decants = True
    db.commit()
    pid = shop["aventus"]
    # The shop's switch is on, but the new decants are hidden and have no price.
    public = client.get(f"/api/products/{pid}").json()
    assert {(v["volume_ml"], v["is_decant"]) for v in public["variants"]} == {(100, False)}
    item = client.get("/api/products", params={"q": "Aventus"}).json()["items"][0]
    assert item["volumes"] == [100] and item["min_price"] == 90000
    hidden = decant_rows(db, pid)[0].id
    r = client.post(
        "/api/orders", json={**CHECKOUT, "items": [{"variant_id": hidden, "quantity": 1}]}
    )
    assert r.status_code in (404, 409, 422)
    # Even ticked on, a decant without a price stays out of sight (the old app, a stray tick).
    row = db.get(ProductVariant, hidden)
    row.is_active = True
    db.commit()
    public = client.get(f"/api/products/{pid}").json()
    assert {v["is_decant"] for v in public["variants"]} == {False}
    # The admin sees them all, with the tick off.
    admin = client.get(f"/api/admin/products/{pid}", headers=shop["h"]).json()
    assert len([v for v in admin["variants"] if v["is_decant"]]) == 3


def test_a_decant_is_ticked_on_only_with_a_price(client, db, shop):
    decants.create_missing(db, apply=True)
    db.get(PricingSettings, 1).show_decants = True
    db.commit()
    pid, h = shop["aventus"], shop["h"]
    variant = decant_rows(db, pid)[0]
    url = f"/api/admin/variants/{variant.id}"
    r = client.patch(url, json={"is_active": True}, headers=h)
    assert r.status_code == 422 and "цену" in r.json()["detail"]
    r = client.patch(url, json={"is_active": True, "retail_price": 3500, "stock": 50}, headers=h)
    assert r.status_code == 200, r.text
    public = client.get(f"/api/products/{pid}").json()
    assert {(v["volume_ml"], v["is_decant"]) for v in public["variants"]} == {
        (100, False),
        (3, True),
    }
    # Taking the price away from a shown decant is refused too.
    assert client.patch(url, json={"retail_price": 0}, headers=h).status_code == 422
    # New decants through the API follow the same rule.
    r = client.post(
        f"/api/admin/products/{pid}/variants",
        json={"volume_ml": 7, "is_decant": True, "retail_price": 0},
        headers=h,
    )
    assert r.status_code == 422
    r = client.post(
        f"/api/admin/products/{pid}/variants",
        json={"volume_ml": 7, "is_decant": True, "retail_price": 0, "is_active": False},
        headers=h,
    )
    assert r.status_code == 201
    assert db.scalar(select(Product.id).where(Product.id == pid)) == pid
