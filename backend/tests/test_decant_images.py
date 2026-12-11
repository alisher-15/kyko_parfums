"""Decant pictures: each decant variant points at the vial of its volume (decant_images.py)."""

from decimal import Decimal

import pytest

from app.cli import main
from app.db import SessionLocal
from app.models import Brand, Product, ProductVariant
from app.services import decant_images as decants


@pytest.fixture
def pictures(tmp_path):
    for ml in (5, 10):
        (tmp_path / f"{ml}.webp").write_bytes(b"webp")
    return tmp_path


@pytest.fixture
def product(db):
    p = Product(brand=Brand(name="Chanel"), name="Coco", type="EDP", category="x", gender="female")
    p.variants = [
        ProductVariant(volume_ml=ml, is_tester=True, retail_price=Decimal("10"))
        for ml in (5, 10, 15)
    ] + [ProductVariant(volume_ml=100, retail_price=Decimal("100"))]
    db.add(p)
    db.commit()
    return p


# is_tester stands in for the decant flag until the decants model is merged.
FLAG = ProductVariant.is_tester


def test_plan_sets_the_picture_of_each_volume_and_reports_a_missing_one(db, product, pictures):
    plans = {p.volume_ml: p for p in decants.plan(db, directory=pictures, flag=FLAG)}
    assert set(plans) == {5, 10, 15}  # the 100 ml bottle is not a decant
    assert plans[5].target == "/decants/5.webp" and plans[5].action == "set"
    assert plans[10].target == "/decants/10.webp"
    assert plans[15].action == "no-image" and plans[15].target is None


def test_apply_is_idempotent_and_keeps_hand_set_photos(db, product, pictures):
    by_vol = {v.volume_ml: v for v in product.variants if v.is_tester}
    by_vol[10].photo_url = "https://cdn.example.com/custom.jpg"
    db.commit()

    plans = decants.plan(db, directory=pictures, flag=FLAG)
    assert decants.apply(db, plans) == 1
    db.commit()
    db.expire_all()
    assert db.get(ProductVariant, by_vol[5].id).photo_url == "/decants/5.webp"
    assert db.get(ProductVariant, by_vol[10].id).photo_url == "https://cdn.example.com/custom.jpg"

    again = decants.plan(db, directory=pictures, flag=FLAG)
    assert {p.volume_ml: p.action for p in again} == {
        5: "unchanged",
        10: "keep-custom",
        15: "no-image",
    }
    assert decants.apply(db, again) == 0

    forced = decants.plan(db, directory=pictures, force=True, flag=FLAG)
    assert {p.volume_ml: p.action for p in forced}[10] == "set"


def test_cli_without_the_decant_flag_says_so(capsys, pictures):
    if hasattr(ProductVariant, "is_decant"):
        pytest.skip("decants model is present")
    assert main(["attach-decant-images", "--dir", str(pictures)]) == 2
    assert "not available" in capsys.readouterr().err


def test_cli_is_a_dry_run_unless_applied(monkeypatch, capsys, db, product, pictures):
    monkeypatch.setattr(decants, "_flag", lambda: FLAG)
    monkeypatch.setattr("app.cli.SessionLocal", SessionLocal)
    assert main(["attach-decant-images", "--dir", str(pictures)]) == 0
    assert "Dry run" in capsys.readouterr().out
    db.expire_all()
    assert all(v.photo_url is None for v in db.query(ProductVariant).all())

    assert main(["attach-decant-images", "--dir", str(pictures), "--apply"]) == 0
    db.expire_all()
    got = {v.volume_ml: v.photo_url for v in db.query(ProductVariant).filter_by(is_tester=True)}
    assert got == {5: "/decants/5.webp", 10: "/decants/10.webp", 15: None}


def test_a_products_composite_wins_over_the_generic_picture(db, product, pictures, tmp_path):
    import json

    url = "https://pub.example.r2.dev/decants/{}/ab12cd34-{}.webp"
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                str(product.id): {
                    "status": "ok",
                    "urls": {"5": url.format(product.id, 5), "10": url.format(product.id, 10)},
                },
                "999": {"status": "skipped", "reason": "multiple"},
            }
        )
    )
    composites = decants.load_manifest(manifest)
    assert list(composites) == [product.id]

    plans = {
        p.volume_ml: p
        for p in decants.plan(db, directory=pictures, flag=FLAG, composites=composites)
    }
    assert plans[5].source == "composite" and plans[5].target == url.format(product.id, 5)
    assert plans[15].source == "generic" and plans[15].action == "no-image"
    decants.apply(db, list(plans.values()))
    db.commit()
    # a composite we put there earlier counts as ours: it is replaced by a newer one, not kept
    again = decants.plan(db, directory=pictures, flag=FLAG, composites=composites)
    assert {p.volume_ml: p.action for p in again}[5] == "unchanged"
    newer = {product.id: {5: url.format(product.id, 55)}}
    assert {
        p.volume_ml: p.action
        for p in decants.plan(db, directory=pictures, flag=FLAG, composites=newer)
    }[5] == "set"


def test_a_picture_the_server_drew_is_kept_until_the_vps_has_one(db, product, pictures):
    """services/decant_composite.py draws a product's own picture; the nightly attach must not put
    the generic one back over it, only a VPS composite of that product."""
    by_vol = {v.volume_ml: v for v in product.variants if v.is_tester}
    drawn = f"https://pub.example.r2.dev/decants/{product.id}/auto-1a2b3c4d5e-5.webp"
    by_vol[5].photo_url = drawn
    db.commit()

    plans = {p.volume_ml: p for p in decants.plan(db, directory=pictures, flag=FLAG)}
    assert plans[5].action == "keep-drawn"
    vps = {product.id: {5: f"https://pub.example.r2.dev/decants/{product.id}/ab12cd34-5.webp"}}
    plans = {
        p.volume_ml: p for p in decants.plan(db, directory=pictures, flag=FLAG, composites=vps)
    }
    assert plans[5].action == "set" and plans[5].target == vps[product.id][5]
    forced = decants.plan(db, directory=pictures, flag=FLAG, force=True)
    assert {p.volume_ml: p.action for p in forced}[5] == "set"
    # --force with the VPS composite: the composite, not the generic picture.
    forced = {
        p.volume_ml: p
        for p in decants.plan(db, directory=pictures, flag=FLAG, composites=vps, force=True)
    }
    assert forced[5].action == "set" and forced[5].target == vps[product.id][5]
    # Once attached, the VPS composite stays: the plan says unchanged.
    by_vol[5].photo_url = vps[product.id][5]
    db.commit()
    again = decants.plan(db, directory=pictures, flag=FLAG, composites=vps)
    assert {p.volume_ml: p.action for p in again}[5] == "unchanged"
