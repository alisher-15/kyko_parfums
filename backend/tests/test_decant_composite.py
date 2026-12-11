"""A product's own decant pictures, drawn by the server (services/decant_composite.py): the same
layout as scripts/decant_images.py, drawn when a perfume gets a photo, never over a hand-set one."""

import importlib.util
import io
import re
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

from app.config import get_settings
from app.db import SessionLocal
from app.models import Brand, Product, ProductVariant, UserRole
from app.services import categories, decant_composite, supplier_products

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "decant_images.py"


def _script():
    spec = importlib.util.spec_from_file_location("decant_images_script", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def bottle(size=(700, 1000), colour=(60, 40, 30), background=(255, 255, 255), second=False):
    """A lone dark bottle on white, as the catalog's normalized photos are."""
    im = Image.new("RGB", size, background)
    d = ImageDraw.Draw(im)
    w, h = size
    d.rectangle((w * 0.42, h * 0.12, w * 0.58, h * 0.25), fill=colour)  # the cap
    d.rounded_rectangle((w * 0.25, h * 0.25, w * 0.75, h * 0.9), radius=40, fill=colour)
    if second:
        d.rectangle((w * 0.02, h * 0.5, w * 0.2, h * 0.9), fill=colour)
    return im


def png(im: Image.Image) -> bytes:
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


@pytest.mark.parametrize("with_bottle", [False, True])
def test_the_layout_is_the_scripts(with_bottle):
    """The vials' labels and the bottle land where scripts/decant_images.scene puts them."""
    di = _script()
    sizes = [3, 5, 10]
    photo = bottle() if with_bottle else None
    svg = di.scene(sizes, 5, photo)
    lay = decant_composite.layout(sizes, photo)
    labels = [(float(x), float(y)) for x, y in re.findall(r'<text x="([\d.]+)" y="([\d.]+)"', svg)]
    assert len(labels) == 3
    for (x, y), cx in zip(labels, lay.centres, strict=True):
        assert x == pytest.approx(cx, abs=0.01)
        assert y == pytest.approx(lay.base_y + lay.label_y, abs=0.01)
    if with_bottle:
        x, y, w, h = map(
            float,
            re.search(
                r'<image x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)"', svg
            ).groups(),
        )
        assert (x, y) == (pytest.approx(lay.bottle_x), pytest.approx(lay.bottle_y))
        assert (w, h) == lay.bottle.size


def test_render_draws_the_bottle_beside_the_vials():
    picture = decant_composite.render([3, 5, 10], 10, bottle())
    assert picture.size == (1800, 1800) and picture.mode == "RGB"
    lay = decant_composite.layout([3, 5, 10], bottle())
    middle = (
        round(lay.bottle_x + lay.bottle.width / 2),
        round(lay.bottle_y + lay.bottle.height * 0.6),
    )
    assert max(picture.getpixel(middle)) < 100  # the dark bottle, multiplied onto the backdrop
    assert min(picture.getpixel((40, 40))) > 200  # the light backdrop in the corner


def test_only_a_lone_bottle_on_white_is_drawn():
    assert decant_composite.bottle_problem(bottle()) is None
    assert decant_composite.bottle_problem(bottle(size=(300, 300))) == "small"
    assert decant_composite.bottle_problem(bottle(background=(120, 120, 120))) == "background"
    assert decant_composite.bottle_problem(bottle(second=True)) == "multiple"
    assert decant_composite.bottle_problem(Image.new("RGB", (600, 600), "white")) == "no-object"


def test_replaceable():
    assert decant_composite.replaceable(None)
    assert decant_composite.replaceable("/decants/5.webp")
    assert decant_composite.replaceable("https://cdn.kyko.kz/decants/7/ab12cd34-5.webp")
    assert not decant_composite.replaceable("https://cdn.kyko.kz/products/own.jpg")


@pytest.fixture
def media(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "media_dir", tmp_path)
    (tmp_path / "products").mkdir()
    (tmp_path / "products" / "bottle.png").write_bytes(png(bottle()))
    (tmp_path / "products" / "other.png").write_bytes(png(bottle(colour=(20, 60, 90))))
    (tmp_path / "products" / "dark.png").write_bytes(png(bottle(background=(90, 90, 90))))
    return tmp_path


def create(client, auth, db, image_url=None, section="Парфюмерия"):
    h = auth(UserRole.admin)
    brand = db.query(Brand).filter_by(name="Armani").one_or_none() or Brand(name="Armani")
    db.add(brand)
    db.commit()
    body = {
        "brand_id": brand.id,
        "name": "Acqua di Gio",
        "category_id": categories.find(categories.load_tree(db), section).id,
        "variants": [{"volume_ml": 100, "retail_price": 50000, "stock": 1}],
    }
    if image_url:
        body["image_url"] = image_url
    res = client.post("/api/admin/products", json=body, headers=h)
    assert res.status_code == 201, res.text
    return res.json()["id"], h


def decant_photos(client, pid, h):
    product = client.get(f"/api/admin/products/{pid}", headers=h).json()
    return {v["volume_ml"]: v["photo_url"] for v in product["variants"] if v["is_decant"]}


def test_a_new_perfume_with_a_photo_gets_its_own_decant_pictures(client, auth, db, media):
    pid, h = create(client, auth, db, "/media/products/bottle.png")
    photos = decant_photos(client, pid, h)
    assert set(photos) == {3, 5, 10}
    for ml, url in photos.items():
        assert url.startswith(f"/media/decants/{pid}/auto-") and url.endswith(f"-{ml}.webp")
        saved = Image.open(media / url.removeprefix("/media/"))
        assert saved.size == (1800, 1800) and saved.format == "WEBP"


def test_without_a_usable_photo_the_generic_picture_stays(client, auth, db, media):
    pid, h = create(client, auth, db)
    assert decant_photos(client, pid, h) == {ml: f"/decants/{ml}.webp" for ml in (3, 5, 10)}
    pid, h = create(client, auth, db, "/media/products/dark.png")  # not a bottle on white
    assert decant_photos(client, pid, h)[5] == "/decants/5.webp"


def test_a_new_photo_redraws_them_but_never_a_photo_set_by_hand(client, auth, db, media):
    pid, h = create(client, auth, db, "/media/products/bottle.png")
    before = decant_photos(client, pid, h)
    product = client.get(f"/api/admin/products/{pid}", headers=h).json()
    three = next(v for v in product["variants"] if v["is_decant"] and v["volume_ml"] == 3)
    own = "/media/products/my-decant.jpg"
    res = client.patch(f"/api/admin/variants/{three['id']}", json={"photo_url": own}, headers=h)
    assert res.status_code == 200, res.text

    client.patch(
        f"/api/admin/products/{pid}", json={"image_url": "/media/products/other.png"}, headers=h
    )
    after = decant_photos(client, pid, h)
    assert after[3] == own
    assert after[5] != before[5] and after[5].startswith(f"/media/decants/{pid}/auto-")
    # Saving the product again with the same photo draws nothing new.
    client.patch(f"/api/admin/products/{pid}", json={"name": "Acqua di Gio Profumo"}, headers=h)
    assert decant_photos(client, pid, h) == after


def test_a_failed_drawing_never_breaks_saving_the_product(client, auth, db, media, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("no fonts")

    monkeypatch.setattr(decant_composite, "render", broken)
    pid, h = create(client, auth, db, "/media/products/bottle.png")
    assert decant_photos(client, pid, h)[10] == "/decants/10.webp"


def test_a_product_that_is_gone_or_not_a_perfume_is_left_alone(client, auth, db, media):
    assert decant_composite.refresh(db, 12345) == 0  # no such product (a card taken back)
    pid, _ = create(client, auth, db, "/media/products/bottle.png", section="Аксессуары")
    assert decant_composite.refresh(db, pid) == 0


def test_a_hand_set_photo_or_a_new_bottle_meanwhile_is_kept(client, auth, db, media, monkeypatch):
    """Drawing takes seconds: what the owner saved meanwhile wins over the drawing."""
    pid, h = create(client, auth, db)  # no photo yet: the generic pictures
    product = db.get(Product, pid)
    product.image_url = "/media/products/bottle.png"
    db.commit()
    three = next(v.id for v in product.variants if v.is_decant and v.volume_ml == 3)
    own = "/media/products/my-decant.jpg"
    draw = decant_composite.render

    def owner_saves_meanwhile(*args, **kwargs):
        with SessionLocal() as other:
            other.get(ProductVariant, three).photo_url = own
            other.commit()
        return draw(*args, **kwargs)

    monkeypatch.setattr(decant_composite, "render", owner_saves_meanwhile)
    assert decant_composite.refresh(db, pid) == 2
    db.commit()
    photos = decant_photos(client, pid, h)
    assert photos[3] == own and photos[5].startswith(f"/media/decants/{pid}/auto-")

    def new_photo_meanwhile(*args, **kwargs):
        with SessionLocal() as other:
            other.get(Product, pid).image_url = "/media/products/other.png"
            other.commit()
        return draw(*args, **kwargs)

    db.expire_all()
    for v in db.get(Product, pid).variants:
        if v.is_decant and v.volume_ml != 3:
            v.photo_url = f"/decants/{v.volume_ml}.webp"
    db.commit()
    monkeypatch.setattr(decant_composite, "render", new_photo_meanwhile)
    # The old bottle is not written: the new photo's own refresh draws the new one.
    assert decant_composite.refresh(db, pid) == 0
    db.commit()
    assert decant_photos(client, pid, h)[5] == "/decants/5.webp"


def test_a_supplier_card_redraws_only_a_new_product_or_a_new_photo(
    client, auth, db, media, monkeypatch
):
    """A volume added to a product the site has must not redraw a VPS composite of its decants."""
    drawn = []
    monkeypatch.setattr(decant_composite, "refresh_in_background", drawn.append)
    h = auth(UserRole.admin)
    card = {"brand": "Creed", "name": "Aventus", "type": "EDP", "retail_price": 60000}
    made = client.post("/api/admin/cards", json={**card, "volume_ml": 100}, headers=h).json()
    assert made["product_created"] and drawn == [made["product_id"]]
    pid = made["product_id"]
    product = db.get(Product, pid)
    product.image_url = "/media/products/bottle.png"
    vps = f"https://pub.example.r2.dev/decants/{pid}/ab12cd34-5.webp"
    next(v for v in product.variants if v.is_decant and v.volume_ml == 5).photo_url = vps
    db.commit()

    r = client.post("/api/admin/cards", json={**card, "volume_ml": 50}, headers=h)
    assert r.status_code == 201, r.text
    assert not r.json()["product_created"] and drawn == [pid]  # nothing new drawn

    # The service says when a card gave an existing product its photo.
    product.image_url = None
    db.commit()
    made = supplier_products.create(
        db,
        None,
        None,
        supplier_products.NewCard(
            brand="Creed",
            name="Aventus",
            type="EDP",
            volume_ml=30,
            image_url="/media/products/other.png",
        ),
        None,
    )
    assert made.photo_set and not made.product_created
    made = supplier_products.create(
        db,
        None,
        None,
        supplier_products.NewCard(
            brand="Creed",
            name="Aventus",
            type="EDP",
            volume_ml=10,
            image_url="/media/products/bottle.png",
        ),
        None,
    )
    assert not made.photo_set  # the photo it had stays (only empty fields are filled)


def test_a_photo_taken_away_or_unusable_brings_the_generic_pictures_back(
    client, auth, db, media, monkeypatch
):
    """No decant keeps showing a bottle the product no longer has; a hand-set photo stays, and a
    photo that can't be read just now (the bucket is down) changes nothing."""
    pid, h = create(client, auth, db, "/media/products/bottle.png")
    product = client.get(f"/api/admin/products/{pid}", headers=h).json()
    three = next(v for v in product["variants"] if v["is_decant"] and v["volume_ml"] == 3)
    own = "/media/products/my-decant.jpg"
    client.patch(f"/api/admin/variants/{three['id']}", json={"photo_url": own}, headers=h)
    assert decant_photos(client, pid, h)[5].startswith(f"/media/decants/{pid}/auto-")

    with monkeypatch.context() as m:
        m.setattr(decant_composite.creatives, "load_photo", lambda url: None)
        assert decant_composite.refresh(db, pid) == 0  # the same photo, unreadable for now
    assert decant_photos(client, pid, h)[5].startswith(f"/media/decants/{pid}/auto-")

    res = client.patch(f"/api/admin/products/{pid}", json={"image_url": None}, headers=h)
    assert res.status_code == 200, res.text
    assert decant_photos(client, pid, h) == {3: own, 5: "/decants/5.webp", 10: "/decants/10.webp"}

    # A VPS composite of the old bottle goes too when the new photo is not a lone bottle.
    vps = f"https://pub.example.r2.dev/decants/{pid}/ab12cd34-5.webp"
    db.expire_all()
    next(
        v for v in db.get(Product, pid).variants if v.is_decant and v.volume_ml == 5
    ).photo_url = vps
    db.commit()
    res = client.patch(
        f"/api/admin/products/{pid}", json={"image_url": "/media/products/dark.png"}, headers=h
    )
    assert res.status_code == 200, res.text
    assert decant_photos(client, pid, h)[5] == "/decants/5.webp"
