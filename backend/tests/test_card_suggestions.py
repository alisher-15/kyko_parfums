"""A suggested card for an unmatched price list line: the fragrance from the database's list,
its photo and facts in the shop's words (services/fragrance_source.py, card_suggestions.py)."""

import gzip
import io
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy import func, select

from app.config import get_settings
from app.models import FragrancePage, FragranceRef, Product, UserRole
from app.services import card_suggestions, fragrance_source, fragrance_text
from app.services.fragrance_source import parse_page, score
from tests.test_suppliers import _upload, kanat_file, suppliers  # noqa: F401

FIXTURES = Path(__file__).parent / "fixtures"
BASE = "https://www.parfumo.com"
COCO = f"{BASE}/Perfumes/Chanel/Coco_Mademoiselle"
METEORE = f"{BASE}/Perfumes/Louis_Vuitton/meteore"
COCO_PHOTO = (
    "https://media.parfumo.com/perfumes/a2/a24a8c-coco-mademoiselle-eau-de-parfum-chanel_1200.jpg"
    "?width=1200&aspect_ratio=1:1"
)
# The other fragrances of the sitemap: enough of them for a list that is not broken.
FILLER = [(f"Brand_{i // 50}", f"perfume-{i}") for i in range(fragrance_source.MIN_REFS)]
SITEMAP = [
    ("Chanel", "Coco_Mademoiselle"),
    ("Chanel", "Coco_Mademoiselle_Eau_de_Parfum_Intense"),
    ("Chanel", "Coco_Mademoiselle_Eau_de_Toilette"),
    ("Chanel", "coco-mademoiselle-brume-corps"),
    ("Chanel", "Coco_Mademoiselle_Parfum_Cheveux"),
    ("Giorgio_Armani", "Acqua_di_Gioia"),
    ("Kilian", "love-don-t-be-shy"),
    ("Kilian", "love-don-t-be-shy-extreme"),
    ("Xerjoff", "torino21"),
    ("Xerjoff", "torino"),
    ("Louis_Vuitton", "meteore"),
    ("Lacoste", "Essential_Eau_de_Toilette"),
    ("Adidas", "Dynamic_Pulse_Eau_de_Toilette"),
    ("Adidas", "Dynamic_Pulse_After_Shave_Lotion"),
    *FILLER,
]


def _photo() -> bytes:
    im = Image.new("RGB", (480, 480), "white")
    im.paste(Image.new("RGB", (160, 320), (230, 170, 150)), (160, 80))
    buf = io.BytesIO()
    im.save(buf, "JPEG")
    return buf.getvalue()


def _sitemap(pairs) -> bytes:
    body = "".join(f"<url><loc>{BASE}/Perfumes/{b}/{n}</loc></url>" for b, n in pairs)
    return gzip.compress(f"<urlset>{body}</urlset>".encode())


class FakeSource:
    """The fragrance database as the tests see it; counts what was asked."""

    def __init__(self):
        self.asked: list[str] = []
        self.pages = {
            COCO: (FIXTURES / "parfumo_coco_mademoiselle.html").read_bytes(),
            METEORE: (FIXTURES / "parfumo_meteore.html").read_bytes(),
        }

    def __call__(self, url: str, max_bytes: int = 0) -> bytes:
        self.asked.append(url)
        if url == f"{BASE}/sitemap_en.xml":
            return (
                f"<sitemapindex><sitemap><loc>{BASE}/sitemap/sitemap_en_perfums1.xml.gz</loc>"
                f"</sitemap><sitemap><loc>{BASE}/sitemap/sitemap_en_forum1.xml.gz</loc>"
                "</sitemap></sitemapindex>"
            ).encode()
        if url == f"{BASE}/sitemap/sitemap_en_perfums1.xml.gz":
            return _sitemap(SITEMAP)
        if url in self.pages:
            return self.pages[url]
        if url.startswith("https://media.parfumo.com/") or url.startswith("https://fimgs.net/"):
            return _photo()
        raise fragrance_source.SourceError(f"404 {url}")


@pytest.fixture
def source(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "fragrance_source_url", BASE)
    monkeypatch.setattr(get_settings(), "media_dir", tmp_path)
    monkeypatch.setattr(get_settings(), "r2_bucket", "")
    fake = FakeSource()
    monkeypatch.setattr(fragrance_source, "fetch", fake)
    monkeypatch.setattr(fragrance_source, "_brand_keys", (None, []))
    return fake


@pytest.fixture
def owner(client, auth):
    return auth(UserRole.admin)


def test_a_page_gives_facts_and_the_shop_writes_its_own_description():
    facts = parse_page((FIXTURES / "parfumo_coco_mademoiselle.html").read_text(), COCO)
    assert (facts.brand, facts.name, facts.type, facts.gender, facts.year) == (
        "Chanel",
        "Coco Mademoiselle",
        "EDP",
        "female",
        2001,
    )
    assert facts.image_url == COCO_PHOTO
    assert facts.barcodes == ["3145891165388"]
    assert facts.top[:2] == ["Orange", "Mandarin orange"] and "Patchouli" in facts.base
    assert facts.accords[:2] == ["Floral", "Sweet"]
    assert fragrance_text.notes_ru(facts.top) == [
        "апельсин",
        "мандарин",
        "бергамот",
        "цветок апельсина",
    ]
    text = fragrance_text.describe(
        brand=facts.brand,
        name=facts.name,
        gender=facts.gender,
        year=facts.year,
        accords=facts.accords,
        top=fragrance_text.notes_ru(facts.top),
        mid=fragrance_text.notes_ru(facts.mid),
        base=fragrance_text.notes_ru(facts.base),
        notes=[],
    )
    assert text.startswith("Coco Mademoiselle от Chanel — женский цветочно-сладкий аромат 2001")
    assert "в базе пачули, ветивер и белый мускус" in text
    # A page without the pyramid: its notes are one list.
    flat = parse_page((FIXTURES / "parfumo_meteore.html").read_text(), METEORE)
    assert flat.top == [] and flat.notes[0] == "Calabrian bergamot"
    assert flat.gender == "male" and flat.name == "Météore"


def test_a_note_the_dictionary_does_not_know_stays_as_written():
    assert fragrance_text.note_ru("Sicilian mandarin orange") == "мандарин"
    assert fragrance_text.note_ru("Unobtainium") == "Unobtainium"
    assert fragrance_text.notes_ru(["Bulgarian rose", "Turkish rose", "Rose"]) == [
        "болгарская роза",
        "турецкая роза",
        "роза",
    ]


def test_the_name_and_type_decide_and_body_mists_lose():
    assert score("Coco Mademoiselle", "EDP", "Coco_Mademoiselle") > score(
        "Coco Mademoiselle", "EDP", "Coco_Mademoiselle_Eau_de_Toilette"
    )
    assert score("Coco Mademoiselle Intense", "EDP", "Coco_Mademoiselle_Eau_de_Parfum_Intense") > (
        score("Coco Mademoiselle Intense", "EDP", "Coco_Mademoiselle")
    )
    assert (
        score("Dynamic Pulse", "EDT", "Dynamic_Pulse_Eau_de_Toilette")
        > score("Dynamic Pulse", "EDT", "Dynamic_Pulse_After_Shave_Lotion") + 0.3
    )
    assert score("Torino 21", "EDP", "torino21") > score("Torino 21", "EDP", "torino")
    assert score("Love Don't Be Shy", "EDP", "love-don-t-be-shy") > score(
        "Love Don't Be Shy", "EDP", "love-don-t-be-shy-extreme"
    )


def test_a_line_gets_a_suggested_card_and_the_page_is_read_once(client, owner, db, source):
    line = "CHANEL Coco Mademoiselle L EdP 50 (спец,цена)"
    r = client.post("/api/admin/cards/suggest", json={"line": line}, headers=owner)
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["enabled"] and s["error"] is None
    assert s["candidates"][0]["url"] == COCO
    assert s["candidates"][0]["confidence"] == "high"
    card = s["card"]
    assert (card["name"], card["type"], card["gender"], card["group"]) == (
        "Coco Mademoiselle",
        "EDP",
        "female",
        "Цветочные",
    )
    assert card["image_url"] == COCO_PHOTO
    assert card["top_notes"].startswith("апельсин, мандарин")
    assert "женский цветочно-сладкий" in card["description"]
    # The list was loaded once, from the sitemap; the page is kept.
    assert db.scalar(select(func.count()).select_from(FragranceRef)) == len(SITEMAP)
    assert db.get(FragrancePage, COCO) is not None
    asked = len(source.asked)
    again = client.post("/api/admin/cards/suggest", json={"line": line}, headers=owner).json()
    assert again["card"]["url"] == COCO
    assert len(source.asked) == asked  # neither the list nor the page asked again

    # A brand the list spells out («Armani» → Giorgio Armani).
    r = client.post(
        "/api/admin/cards/suggest", json={"line": "Armani Acqua di GIOIA W EdP 100"}, headers=owner
    ).json()
    assert r["candidates"][0]["url"] == f"{BASE}/Perfumes/Giorgio_Armani/Acqua_di_Gioia"


def test_the_barcode_on_the_page_makes_it_sure(client, owner, source):
    r = client.post(
        "/api/admin/cards/suggest",
        json={"line": "CHANEL COCO MADEMOISELLE edp (L) 50ml", "barcode": "3145891165388"},
        headers=owner,
    ).json()
    assert r["card"]["barcode_match"] and r["candidates"][0]["confidence"] == "high"


def test_nothing_found_and_a_pasted_link(client, owner, source):
    r = client.post(
        "/api/admin/cards/suggest", json={"line": "JHG POWDER LOVE W EdP 100"}, headers=owner
    ).json()
    assert r["enabled"] and r["candidates"] == [] and r["card"] is None
    # A Fragrantica link: its pages are closed to servers, the photo comes by the id.
    link = "https://www.fragrantica.com/perfume/Chanel/Coco-Mademoiselle-611.html"
    r = client.post("/api/admin/cards/suggest/source", json={"url": link}, headers=owner)
    assert r.status_code == 200, r.text
    card = r.json()
    assert card["source"] == "fragrantica"
    assert card["image_url"] == "https://fimgs.net/mdimg/perfume/375x500.611.jpg"
    assert (card["brand"], card["name"]) == ("Chanel", "Coco Mademoiselle")
    assert not any(u.startswith("https://www.fragrantica.com") for u in source.asked)
    # A picked Parfumo fragrance.
    r = client.post("/api/admin/cards/suggest/source", json={"url": METEORE}, headers=owner)
    assert r.json()["name"] == "Météore"
    # Anything else is refused, and the server is never sent to it.
    for url in ("https://example.com/perfume.html", "http://127.0.0.1/Perfumes/a/b"):
        r = client.post("/api/admin/cards/suggest/source", json={"url": url}, headers=owner)
        assert r.status_code == 422
    assert not any("example.com" in u or "127.0.0.1" in u for u in source.asked)


def test_suggestions_are_off_without_a_source(client, owner, monkeypatch):
    monkeypatch.setattr(get_settings(), "fragrance_source_url", "")
    r = client.post("/api/admin/cards/suggest", json={"line": "X Y EdP 50"}, headers=owner)
    assert r.json() == {"enabled": False, "candidates": [], "card": None, "error": None}


def test_only_the_owner_asks_for_suggestions(client, auth, source):
    for role in (UserRole.cashier, UserRole.warehouse, UserRole.retail):
        r = client.post("/api/admin/cards/suggest", json={"line": "a b"}, headers=auth(role))
        assert r.status_code == 403


def test_creating_from_a_suggestion_takes_the_photo_and_the_facts(
    client,
    owner,
    db,
    source,
    tmp_path,
    suppliers,  # noqa: F811
):
    kanat = suppliers["kanat"]
    line = "CHANEL Coco Mademoiselle L EdP 50"
    _upload(client, owner, kanat, kanat_file([(line, 50000)]))
    card = client.post("/api/admin/cards/suggest", json={"line": line}, headers=owner).json()[
        "card"
    ]
    r = client.post(
        "/api/admin/cards",
        json={
            "supplier_id": kanat.id,
            "line": line,
            "brand": "Chanel",
            "name": card["name"],
            "type": card["type"],
            "gender": card["gender"],
            "volume_ml": 50,
            "image_url": card["image_url"],
            "description": card["description"],
            "top_notes": card["top_notes"],
            "mid_notes": card["mid_notes"],
            "base_notes": card["base_notes"],
            "group": card["group"],
        },
        headers=owner,
    )
    assert r.status_code == 201, r.text
    made = r.json()
    assert made["photo_note"] is None
    product = db.get(Product, made["product_id"])
    db.refresh(product)
    assert product.image_url and product.image_url.startswith("/media/products/")
    stored = tmp_path / product.image_url.removeprefix("/media/")
    assert Image.open(stored).size == (600, 600)  # the shop's photo format
    assert product.description == card["description"]
    assert product.top_notes == card["top_notes"] and product.category == "Цветочные"
    assert not product.is_active  # no price: hidden, as any card made from a line

    # A second volume of the same product keeps what the product has.
    r = client.post(
        "/api/admin/cards",
        json={
            "brand": "Chanel",
            "name": "Coco Mademoiselle",
            "type": "EDP",
            "volume_ml": 100,
            "description": "Другое описание",
            "group": "Восточные",
        },
        headers=owner,
    )
    assert r.status_code == 201 and r.json()["product_id"] == product.id
    db.refresh(product)
    assert product.description == card["description"] and product.category == "Цветочные"


def test_a_photo_from_anywhere_else_is_refused_and_a_failed_one_is_said(client, owner, db, source):
    body = {"brand": "Chanel", "name": "No 5", "type": "EDP", "volume_ml": 50}
    r = client.post(
        "/api/admin/cards",
        json={**body, "image_url": "https://example.com/x.jpg"},
        headers=owner,
    )
    assert r.status_code == 422
    assert db.scalar(select(func.count()).select_from(Product)) == 0
    r = client.post(
        "/api/admin/cards",
        json={**body, "image_url": "https://www.parfumo.com/missing.jpg"},
        headers=owner,
    )
    assert r.status_code == 201, r.text
    assert r.json()["photo_note"].startswith("Фото не скачалось")
    assert db.get(Product, r.json()["product_id"]).image_url is None


def test_a_broken_sitemap_never_empties_the_list(db, source, monkeypatch):
    monkeypatch.setattr(fragrance_source, "MIN_REFS", 10)
    fragrance_source.refresh_index(db)
    db.commit()
    count = db.scalar(select(func.count()).select_from(FragranceRef))
    source.pages = {}
    monkeypatch.setattr(fragrance_source, "MIN_REFS", count + 1)
    with pytest.raises(fragrance_source.SourceError):
        fragrance_source.refresh_index(db)
    db.rollback()
    assert db.scalar(select(func.count()).select_from(FragranceRef)) == count


def _from_link(client, owner, url, **extra):
    return client.post("/api/admin/cards/suggest/source", json={"url": url, **extra}, headers=owner)


def test_a_pasted_link_is_found_in_what_was_pasted():
    clean = fragrance_source.clean_link
    url = "https://www.fragrantica.ru/perfume/Chanel/Coco-Mademoiselle-611.html"
    assert clean(f"Вот он: {url}?utm_source=app#reviews )") == url
    assert clean("fragrantica.ru/perfume/Chanel/Coco-Mademoiselle-611.html") == url.replace(
        "www.", ""
    )
    assert clean(f"  {url.upper()[:8].lower()}{url[8:]}, ") == url
    assert clean("http://WWW.Parfumo.com/Perfumes/Chanel/Coco_Mademoiselle/") == (
        "https://www.parfumo.com/Perfumes/Chanel/Coco_Mademoiselle/"
    )


def test_a_fragrantica_link_takes_its_notes_from_the_same_fragrance_on_parfumo(
    client, owner, source
):
    link = "https://www.fragrantica.com/perfume/Chanel/Coco-Mademoiselle-611.html"
    card = _from_link(client, owner, link, barcode="3145891165388").json()
    assert card["source"] == "fragrantica" and card["url"] == link
    # Fragrantica's own photo, by the id; the facts from the Parfumo page of the same fragrance.
    assert card["image_url"] == "https://fimgs.net/mdimg/perfume/375x500.611.jpg"
    assert card["facts_url"] == COCO and card["facts_name"] == "Chanel Coco Mademoiselle"
    assert (card["type"], card["gender"], card["year"]) == ("EDP", "female", 2001)
    assert card["top_notes"].startswith("апельсин") and "пачули" in card["base_notes"]
    assert card["description"].startswith("Coco Mademoiselle от Chanel")
    assert card["barcode_match"] and card["matches"] == [] and card["facts_note"] is None
    assert not any("fragrantica" in u for u in source.asked)


def test_every_fragrantica_country_site_and_its_wording(client, owner, source):
    for url in (
        "https://www.fragrantica.ru/perfume/Chanel/Coco-Mademoiselle-611.html",
        "https://www.fragrantica.fr/parfum/Chanel/Coco-Mademoiselle-611.html",
        "https://www.fragrantica.pl/perfumy/Chanel/Coco-Mademoiselle-611.html",
        "https://www.fragrantica.cz/parfemy/Chanel/Coco-Mademoiselle-611.html",
        "https://www.fragrantica.com.br/perfume/Chanel/Coco-Mademoiselle-611.html",
        "https://m.fragrantica.de/parfum/Chanel/Coco-Mademoiselle-611.html?x=1",
        "fragrantica.it/profumo/Chanel/Coco-Mademoiselle-611.html",
    ):
        r = _from_link(client, owner, url)
        assert r.status_code == 200, (url, r.text)
        assert r.json()["image_url"].endswith(".611.jpg") and r.json()["facts_url"] == COCO


def test_a_fragrantica_address_that_is_not_a_fragrance(client, owner, source):
    r = _from_link(client, owner, "https://www.fragrantica.ru/news/Chanel-Coco-20190.html")
    assert r.status_code == 422 and "не на страницу аромата" in r.json()["detail"]
    r = _from_link(client, owner, "https://www.fragrantica.com/designers/Chanel.html")
    assert r.status_code == 422
    # A look-alike host is not Fragrantica, and the server never goes there.
    for url in (
        "https://fragrantica.com.evil.example/perfume/Chanel/Coco-Mademoiselle-611.html",
        "https://evil-fragrantica.com/perfume/Chanel/Coco-Mademoiselle-611.html",
    ):
        r = _from_link(client, owner, url)
        assert r.status_code == 422, url
    assert not any("evil" in u for u in source.asked)


def test_a_doubtful_parfumo_match_is_offered_not_taken(client, owner, source):
    # «Coco» alone may be any of Chanel's Coco Mademoiselle: none is taken, they are offered.
    link = "https://www.fragrantica.com/perfume/Chanel/Coco-12345.html"
    card = _from_link(client, owner, link).json()
    assert card["facts_url"] is None and card["top_notes"] == "" and card["description"] == ""
    assert card["image_url"].endswith(".12345.jpg") and card["matches"]
    assert "выберите" in card["facts_note"]
    # The owner picks one: its notes, the Fragrantica photo stays.
    picked = _from_link(client, owner, link, facts_url=card["matches"][0]["url"]).json()
    assert picked["facts_url"] == card["matches"][0]["url"]
    assert picked["image_url"].endswith(".12345.jpg")
    # Notes are taken from Parfumo only.
    r = _from_link(client, owner, link, facts_url="https://example.com/Perfumes/a/b")
    assert r.status_code == 422
    # A fragrance Parfumo's list doesn't have: the photo and why there are no notes.
    card = _from_link(
        client, owner, "https://www.fragrantica.com/perfume/Nobody-Knows/Unknown-Thing-77.html"
    ).json()
    assert card["matches"] == [] and "не нашлось" in card["facts_note"]
    assert (card["brand"], card["name"]) == ("Nobody Knows", "Unknown Thing")


def test_a_parfumo_country_site_link_is_the_same_page(client, owner, source):
    for url in (
        "https://www.parfumo.de/Parfums/Chanel/Coco_Mademoiselle",
        "http://parfumo.com/Perfumes/Chanel/Coco_Mademoiselle/?ref=share",
    ):
        r = _from_link(client, owner, url)
        assert r.status_code == 200, (url, r.text)
        assert r.json()["url"] == COCO and r.json()["source"] == "parfumo"


def test_the_concentration_in_a_fragrantica_link_picks_that_version(client, owner, source):
    # The Eau de Toilette's page (the test's database can't read it): offered, never the EDP's.
    link = "https://www.fragrantica.com/perfume/Chanel/Coco-Mademoiselle-Eau-de-Toilette-612.html"
    card = _from_link(client, owner, link).json()
    assert card["matches"][0]["url"] == f"{BASE}/Perfumes/Chanel/Coco_Mademoiselle_Eau_de_Toilette"
    assert card["facts_url"] is None and "не прочиталась" in card["facts_note"]
    assert card["top_notes"] == ""


def test_clean_link_keeps_an_address_whole_and_trims_only_a_sentence():
    clean = fragrance_source.clean_link
    # Our own addresses (and a pasted bare one) keep every character of the name.
    for url in (f"{BASE}/Perfumes/Kilian/Love_(2019)", f"{BASE}/Perfumes/Brand/Wow!"):
        assert clean(url) == url
    # Out of a sentence: the sentence's punctuation goes, the address's own «(…)» stays.
    assert (
        clean(f"вот ({BASE}/Perfumes/Kilian/Love_(2019)).") == f"{BASE}/Perfumes/Kilian/Love_(2019)"
    )
    assert clean(f"смотри {BASE}/Perfumes/Chanel/Coco_Mademoiselle…") == COCO
    link = "https://www.fragrantica.com/perfume/Chanel/Coco-Mademoiselle-611.html"
    assert clean(link + "/") == link


def test_an_unmatched_fragrantica_link_still_gives_its_type(client, owner, source):
    link = (
        "https://www.fragrantica.com/perfume/Nobody-Knows/Unknown-Thing-Eau-de-Toilette-99999.html"
    )
    card = _from_link(client, owner, link).json()
    assert (card["brand"], card["name"], card["type"]) == ("Nobody Knows", "Unknown Thing", "EDT")
    assert card["top_notes"] == "" and "не нашлось" in card["facts_note"]


def test_a_bare_address_keeps_its_name_and_a_bare_parfum_stays_in_the_name():
    clean = fragrance_source.clean_link
    assert clean("parfumo.com/Perfumes/Brand/Wow!") == "https://parfumo.com/Perfumes/Brand/Wow!"
    tail = card_suggestions.CONCENTRATION_TAIL
    assert tail.sub("", "Le Parfum") == "Le Parfum"
    assert tail.sub("", "Eau de Parfum") == "Eau de Parfum"
    assert tail.sub("", "Coco Mademoiselle Eau De Toilette") == "Coco Mademoiselle"
