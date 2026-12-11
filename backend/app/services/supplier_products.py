"""A product card made from a supplier's price list line (or an unknown barcode at a receipt).

A supplier's list names things the shop doesn't have yet. Instead of leaving the screen, the owner
makes the card right under the line: ``draft`` reads the line into a brand, name, type, volume and
tester mark and says what the site already has that looks the same (so a duplicate is noticed
before it is made); ``create`` makes the product (or only the new volume of a product the site has),
the barcode, and the link of the line to the new volume, in one transaction. A card made without a
price is hidden: the owner prices it later (the volume's «На сайте» tick shows it, and needs a
price). The supplier's price and the cost come the usual way, when the list is checked again.
``undo`` takes a card back while nothing else uses it (no order, receipt or stock count line, no
stock).
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.models import (
    Brand,
    Category,
    CategoryKind,
    Gender,
    Product,
    ProductVariant,
    Supplier,
    User,
    volume_label,
)
from app.schemas.admin import check_price_order
from app.services import barcodes, categories, decants, markups, price_history, stock
from app.services.importer import normalize_type
from app.services.search import product_name_match
from app.services.suppliers import link_line

TESTER = re.compile(r"(?<![\w])(tester|тестер|test|tst)(?![\w])", re.IGNORECASE)
VOLUME_UNIT = re.compile(r"(?<![\w.])(\d{1,4})\s*(?:ml|мл)(?![\w])", re.IGNORECASE)
TRAILING_VOLUME = re.compile(r"(?<![\w.,])(\d{2,3})\s*$")
TYPE = re.compile(
    r"(?<![\w])(eau\s+de\s+parfum|eau\s+de\s+toilette|eau\s+de\s+cologne|extrait\s+de\s+parfum|"
    r"extract\s+de\s+parfum|edp|edt|edc|extrait|extrdp|exdp|extdp|parfum|perfume)(?![\w])",
    re.IGNORECASE,
)
# 1С shorthands of an extrait: «ExtrdP», «ExdP», «EXTdP».
EXTRAIT_SHORT = {"extrdp", "exdp", "extdp", "extract de parfum"}
# What a list adds to a name that is not the name: «(спец,цена)», «NEW!», «()» left by a tester.
# What a list adds to a name that is not the name: «(спец,цена)», «(Распродажа)», «(под LV
# Symphony)» (any brackets with Russian words), «NEW!», «W/CAP», «()» left by a tester.
NOISE = re.compile(
    r"\([^)]*[а-яё][^)]*\)?|(?<![\w])[cс]пец[\s.,]*цена(?![\w])|(?<![\w])new!(?!\w)|"
    r"(?<![\w])wo?/cap(?![\w])|\(\s*\)",
    re.IGNORECASE,
)
# 1С lists mark the audience with a lone letter: «CHANEL Coco Mademoiselle L EdP 50».
GENDER_LETTER = {"L": Gender.female, "W": Gender.female, "M": Gender.male, "U": Gender.unisex}
SIMILAR_LIMIT = 6


@dataclass
class Parsed:
    brand: str = ""
    brand_id: int | None = None
    name: str = ""
    type: str | None = None
    gender: Gender | None = None
    volume_ml: int | None = None
    tester: bool = False


def _fold(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).casefold().split())


def _title(word: str) -> str:
    return word[:1].upper() + word[1:].lower() if word.isupper() and len(word) > 3 else word


def parse_line(line: str, brands: list[tuple[int, str]]) -> Parsed:
    """«CHANEL Coco Mademoiselle L EdP 50» → brand Chanel, name Coco Mademoiselle, EDP, 50 ml.
    It only suggests: the owner corrects what it got wrong."""
    text = NOISE.sub(" ", unicodedata.normalize("NFKC", line))
    out = Parsed()
    if TESTER.search(text):
        out.tester = True
        text = TESTER.sub(" ", text)
    if m := VOLUME_UNIT.search(text):
        out.volume_ml = int(m.group(1))
        text = text[: m.start()] + " " + text[m.end() :]
    if m := TYPE.search(text):
        word = " ".join(m.group(1).lower().split())
        out.type = "Extrait" if word in EXTRAIT_SHORT else normalize_type(m.group(1))
        # «extrait parfum edp»: the first one says the type, the rest go with it.
        text = TYPE.sub(" ", text)
        text = NOISE.sub(" ", text)
    if out.volume_ml is None and (m := TRAILING_VOLUME.search(text)):
        out.volume_ml = int(m.group(1))
        text = text[: m.start()]
    tokens = [t for t in re.split(r"[\s,;()]+", text) if t]
    # A lone capital letter that says who the perfume is for.
    for i, token in enumerate(tokens):
        if i > 0 and token in GENDER_LETTER:
            out.gender = GENDER_LETTER[token]
            tokens.pop(i)
            break
    folded = [_fold(t) for t in tokens]
    best: tuple[int, str] | None = None
    best_len = 0
    for brand_id, name in brands:
        parts = _fold(name).split()
        if len(parts) > best_len and folded[: len(parts)] == parts:
            best, best_len = (brand_id, name), len(parts)
    if best:
        out.brand_id, out.brand = best
        tokens = tokens[best_len:]
    elif tokens:
        out.brand = _title(tokens[0])
        tokens = tokens[1:]
    out.name = " ".join(_title(t) for t in tokens).strip(" -–")
    return out


@dataclass
class SimilarProduct:
    product_id: int
    label: str
    volumes: list[str] = field(default_factory=list)
    # (variant id, volume label) in the order of `volumes`: «Привязать к нему» picks one.
    variants: list[tuple[int, str]] = field(default_factory=list)


@dataclass
class Draft:
    parsed: Parsed
    barcode: str | None
    # The product the draft names, when the site already has it (then only a volume is added).
    product: SimilarProduct | None = None
    # That product already has this volume: nothing to create, link the line to it.
    variant_id: int | None = None
    variant_label: str | None = None
    barcode_owner: str | None = None
    similar: list[SimilarProduct] = field(default_factory=list)


def _similar(product: Product) -> SimilarProduct:
    # The empty decants every perfume carries say nothing about what it has.
    variants = sorted(
        (
            v
            for v in product.variants
            if not (v.is_decant and not v.is_active and v.retail_price == 0)
        ),
        key=lambda v: (v.is_decant, v.volume_ml or 0),
    )
    labels = [
        volume_label(v.volume_ml, v.is_tester, v.option, v.is_decant) or "вариант" for v in variants
    ]
    return SimilarProduct(
        product_id=product.id,
        label=f"{product.brand.name} {product.name}" + (f" {product.type}" if product.type else ""),
        volumes=labels,
        # Decants are poured, never bought: a price list line is not linked to one.
        variants=[
            (v.id, label) for v, label in zip(variants, labels, strict=True) if not v.is_decant
        ],
    )


def find_product(db: Session, brand_id: int, name: str, ptype: str | None) -> Product | None:
    """The product with this brand and name; of two types the line's own, else the only one."""
    rows = list(
        db.scalars(
            select(Product)
            .where(Product.brand_id == brand_id, func.lower(Product.name) == _fold(name))
            .options(joinedload(Product.brand), joinedload(Product.variants))
        ).unique()
    )
    if ptype:
        same = [p for p in rows if (normalize_type(p.type) or "").lower() == ptype.lower()]
        if same:
            return same[0]
        rows = [p for p in rows if not p.type]
    return rows[0] if len(rows) == 1 else None


def _brands(db: Session) -> list[tuple[int, str]]:
    return list(db.execute(select(Brand.id, Brand.name)).all())  # type: ignore[arg-type]


def draft(db: Session, line: str, barcode: str | None = None) -> Draft:
    parsed = parse_line(line, _brands(db))
    result = Draft(parsed=parsed, barcode=barcode)
    if barcode:
        owner = barcodes.find_variant(db, barcode)
        if owner is not None:
            result.barcode_owner = owner.label
            result.variant_id = owner.id
            result.variant_label = owner.label
    if parsed.brand_id and parsed.name:
        product = find_product(db, parsed.brand_id, parsed.name, parsed.type)
        if product is not None:
            result.product = _similar(product)
            same = next(
                (
                    v
                    for v in product.variants
                    if v.volume_ml == parsed.volume_ml
                    and v.is_tester == parsed.tester
                    and not v.option
                    and not v.is_decant
                ),
                None,
            )
            if same is not None and result.variant_id is None:
                result.variant_id, result.variant_label = same.id, same.label
    query = f"{parsed.brand} {parsed.name}".strip()
    if query:
        found = db.scalars(
            select(Product)
            .join(Brand, Brand.id == Product.brand_id)
            .where(product_name_match(query))
            .options(joinedload(Product.brand), joinedload(Product.variants))
            .order_by(Brand.name, Product.name)
            .limit(SIMILAR_LIMIT)
        ).unique()
        result.similar = [_similar(p) for p in found]
    return result


@dataclass
class NewCard:
    brand: str
    name: str
    volume_ml: int | None
    type: str | None = None
    gender: Gender | None = None
    category_id: int | None = None
    option: str = ""
    tester: bool = False
    barcode: str | None = None
    retail_price: Decimal | None = None
    # Only with a retail price (a card without one is hidden and priced later).
    wholesale_price: Decimal | None = None
    bulk_price: Decimal | None = None
    # A suggested card's facts (services/card_suggestions.py): the photo already in the shop's
    # storage, the notes, the olfactory group and the description in the shop's words.
    image_url: str | None = None
    description: str | None = None
    top_notes: str | None = None
    mid_notes: str | None = None
    base_notes: str | None = None
    group: str | None = None


# NewCard field → Product column, filled from a suggestion.
FACTS = {
    "image_url": "image_url",
    "description": "description",
    "top_notes": "top_notes",
    "mid_notes": "mid_notes",
    "base_notes": "base_notes",
    "group": "category",
}


def _fill(product: Product, card: NewCard) -> None:
    """A suggestion's facts: a new product takes them all, a product the site has only where
    its own field is empty (what the owner wrote stays)."""
    for field_name, column in FACTS.items():
        value = getattr(card, field_name)
        if isinstance(value, str):
            value = value.strip() if column == "description" else " ".join(value.split())
        if value and not getattr(product, column):
            setattr(product, column, value)


@dataclass
class Created:
    product_id: int
    variant_id: int
    product_created: bool
    brand_created: bool
    label: str
    # The card gave the product its photo (a new product's, or an old one that had none).
    photo_set: bool = False


def create(
    db: Session, supplier: Supplier | None, line: str | None, card: NewCard, user: User | None
) -> Created:
    """The card, its barcode and the line's link, in one transaction (the caller's commit)."""
    name = " ".join(card.name.split())
    brand_name = " ".join(card.brand.split())
    if not name or not brand_name:
        raise HTTPException(422, "Укажите бренд и название")
    ptype = normalize_type(card.type) if card.type else None
    price = card.retail_price if card.retail_price and card.retail_price > 0 else Decimal(0)
    wholesale = card.wholesale_price if card.wholesale_price and card.wholesale_price > 0 else None
    bulk = card.bulk_price if card.bulk_price and card.bulk_price > 0 else None
    if price == 0 and (wholesale is not None or bulk is not None):
        raise HTTPException(422, "Оптовые цены указываются вместе с розничной")
    try:
        check_price_order(price if price > 0 else None, wholesale, bulk)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    category = (
        db.get(Category, card.category_id)
        if card.category_id is not None
        else categories.default_perfume_section(db)
    )
    if card.category_id is not None and category is None:
        raise HTTPException(422, "Раздел не найден")
    kind = category.kind if category is not None else CategoryKind.perfume
    try:
        categories.check_variant(kind, card.volume_ml, card.option, card.tester)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if card.barcode:
        owner = barcodes.find_variant(db, card.barcode)
        if owner is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"Штрихкод {barcodes.normalize(card.barcode)} уже у «{owner.label}»: "
                "привяжите строку к нему",
            )

    # Held until the commit, so a merge of this brand waits for the card (or has already moved
    # its products: then the brand is made again, never a foreign-key error).
    brand = db.scalar(
        select(Brand)
        .where(func.lower(Brand.name) == _fold(brand_name))
        .with_for_update(key_share=True)
    )
    brand_created = brand is None
    if brand is None:
        brand = Brand(name=brand_name)
        db.add(brand)
        db.flush()
    product = find_product(db, brand.id, name, ptype) if not brand_created else None
    product_created = product is None
    if product is not None:
        clash = next(
            (
                v
                for v in product.variants
                if v.volume_ml == card.volume_ml
                and v.option.lower() == card.option.lower()
                and v.is_tester == card.tester
                and not v.is_decant
            ),
            None,
        )
        if clash is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"У товара уже есть {clash.label}: привяжите строку к нему",
            )
    else:
        product = Product(
            brand_id=brand.id,
            name=name,
            type=ptype,
            gender=card.gender,
            category_id=category.id if category is not None else None,
            # Without a price the card stays off the site (the list shows a product with no
            # sellable volume); the owner prices it and ticks «Показывать» on the product.
            is_active=price > 0,
        )
        # A new perfume gets its decants at once, hidden and unpriced (services/decants.py).
        decants.add_missing_to_new(product, kind)
        db.add(product)
        db.flush()
    had_photo = bool(product.image_url)
    _fill(product, card)
    variant = ProductVariant(
        product_id=product.id,
        volume_ml=card.volume_ml,
        option=card.option,
        is_tester=card.tester,
        retail_price=price,
        wholesale_price=wholesale,
        bulk_price=bulk,
        # Hidden until it has a price: the owner prices it and ticks «На сайте».
        is_active=price > 0,
        stock=0,
    )
    markups.remember(variant)
    db.add(variant)
    db.flush()
    if card.barcode:
        db.refresh(variant)
        barcodes.attach(db, variant, card.barcode)
    if supplier is not None and line:
        price_history.label(db, f"Создан из прайса {supplier.name}", user)
        link_line(db, supplier, line, variant.id)
    db.flush()
    db.refresh(variant)
    db.refresh(product)
    brand_row = db.get(Brand, brand.id)
    variant_label = f"{brand_row.name} {product.name}" if brand_row else product.name
    return Created(
        product_id=product.id,
        variant_id=variant.id,
        product_created=product_created,
        brand_created=brand_created,
        label=f"{variant_label}, "
        + (volume_label(variant.volume_ml, variant.is_tester, variant.option) or "вариант"),
        photo_set=not had_photo and bool(product.image_url),
    )


def undo(
    db: Session, variant_id: int, product_created: bool = False, brand_created: bool = False
) -> None:
    """Take back a card made from a line: the volume (its links and supplier prices go with it),
    the product when it was made with it and has no other volume, the brand when it was made with
    it and has no other product. Refused once the volume has stock or history
    (`stock.variant_history`)."""
    variant = db.get(ProductVariant, variant_id, with_for_update=True, populate_existing=True)
    if variant is None:
        raise HTTPException(404, "Вариант не найден")
    # The same rule as the admin's delete of a volume (stock, stock movements, order, receipt
    # and count lines): undoing must not erase what deleting would refuse to.
    if stock.variant_history(db, [variant])[variant.id]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "У товара уже есть остаток, движения склада, заказ, приёмка или пересчёт: "
            "отменить нельзя. Чтобы скрыть его, отключите «Показывать на сайте» в карточке "
            "товара",
        )
    product = db.get(Product, variant.product_id)
    db.delete(variant)
    db.flush()
    if product is not None and product_created:
        # The hidden, unpriced decants a new perfume got with it go with it.
        rest = db.scalars(
            select(ProductVariant).where(ProductVariant.product_id == product.id)
        ).all()
        own = [
            v
            for v in rest
            if v.is_decant and not v.is_active and v.retail_price == 0 and v.stock == 0
        ]
        if len(own) == len(rest):
            for v in own:
                db.delete(v)
            db.flush()
            brand_id = product.brand_id
            db.delete(product)
            db.flush()
            if brand_created:
                products = db.scalar(
                    select(func.count()).select_from(Product).where(Product.brand_id == brand_id)
                )
                brand = db.get(Brand, brand_id)
                if brand is not None and not products:
                    db.delete(brand)
