"""Import brands / products / variants from an Excel (.xlsx) or CSV price list.

The importer is tolerant to the layout of the source file:

* the header row is searched among the first rows of the sheet;
* column names are matched against Russian/English aliases (see ``COLUMN_ALIASES``);
* one row = one product, optionally with one variant (volume + prices + stock).
  Several rows with the same brand/name/type add several volumes to the same product;
* a tester is a row marked in a "Тестер" column, or with "tester" / "тестер" written in the
  name, volume or type ("Coco Mademoiselle Tester", "100 мл тестер"). The word is removed from
  the name, so the tester becomes a variant of the same product, next to the bottle;
* a "Раздел" column places the product in the catalog tree ("Макияж / Губы", or a name only
  one node has); new products without it go to the first perfume section;
* re-importing the same file is idempotent: products are matched by (brand, name, type) and
  only non-empty cells overwrite existing values.
"""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook, load_workbook
from sqlalchemy import select
from sqlalchemy.orm import Session, contains_eager, joinedload, selectinload

from app.models import (
    Brand,
    CategoryKind,
    Gender,
    Product,
    ProductVariant,
    StockReason,
    Supplier,
    SupplierPrice,
    User,
    VariantBarcode,
    volume_label,
)
from app.schemas.admin import ImportReport, ImportRowError, check_price_order
from app.services import bottles, categories, markups, price_history, sheets
from app.services.stock import set_stock

# fmt: off
COLUMN_ALIASES: dict[str, list[str]] = {
    "brand": ["brand", "бренд", "марка", "производитель", "торговая марка"],
    "name": ["name", "название", "наименование", "аромат", "товар", "product", "название аромата"],
    "type": ["type", "тип", "концентрация", "вид", "тип аромата"],
    # The catalog tree: «Макияж / Губы» or a name only one node has («Губы»).
    "section": ["section", "раздел", "раздел каталога", "категория каталога", "catalog category"],
    "category": [
        "category", "категория", "олфактивная группа", "группа", "семейство",
        "группа ароматов", "olfactory group", "family",
    ],
    "gender": ["gender", "пол", "для кого", "sex"],
    "longevity": ["longevity", "стойкость"],
    "top_notes": [
        "top_notes", "top notes", "верхние ноты", "ноты верха", "верх", "начальные ноты",
        "ноты верхние",
    ],
    "mid_notes": [
        "mid_notes", "middle notes", "heart notes", "ноты сердца", "средние ноты", "сердце",
        "ноты средние", "ноты сердце",
    ],
    "base_notes": [
        "base_notes", "base notes", "базовые ноты", "ноты базы", "база", "конечные ноты",
        "ноты базовые", "ноты база", "шлейф",
    ],
    "description": ["description", "описание"],
    "image_url": ["image_url", "image", "фото", "photo", "photo_url", "изображение", "картинка"],
    "volume_ml": ["volume_ml", "volume", "объем", "объем мл", "мл", "объем ml"],
    "option": ["option", "вариант", "цвет", "оттенок", "размер"],
    "is_tester": [
        "is_tester", "tester", "тестер", "товар/тестер", "тестер/товар", "товар или тестер",
    ],
    "is_decant": ["is_decant", "decant", "распив", "распивы", "разлив"],
    "retail_price": [
        "retail_price", "розница", "розничная цена", "цена розница", "цена", "price",
        "цена розничная",
    ],
    "wholesale_price": ["wholesale_price", "опт", "оптовая цена", "цена опт", "цена оптовая"],
    "bulk_price": [
        "bulk_price", "крупный опт", "цена крупный опт", "цена крупного опта", "крупнооптовая цена",
    ],
    "stock": ["stock", "остаток", "остатки", "количество", "кол во", "наличие", "склад"],
    "sku": ["sku", "артикул", "код"],
    "barcode": [
        "barcode", "barcodes", "штрихкод", "штрихкоды", "штрих код", "ean", "ean13", "ean 13",
    ],
    "cost_price": [
        "cost_price", "cost", "себестоимость", "закупочная цена", "цена закупки", "закупка",
    ],
    "is_active": ["is_active", "активен", "активный", "опубликован"],
}
# fmt: on

TEMPLATE_COLUMNS = [
    ("brand", "Бренд"),
    ("name", "Название"),
    ("section", "Раздел"),
    ("type", "Тип"),
    ("category", "Олфактивная группа"),
    ("gender", "Пол"),
    ("longevity", "Стойкость"),
    ("top_notes", "Верхние ноты"),
    ("mid_notes", "Ноты сердца"),
    ("base_notes", "Базовые ноты"),
    ("description", "Описание"),
    ("image_url", "Фото"),
    ("volume_ml", "Объём, мл"),
    ("option", "Вариант"),
    ("is_tester", "Тестер"),
    ("is_decant", "Распив"),
    ("retail_price", "Розничная цена"),
    ("wholesale_price", "Оптовая цена"),
    ("bulk_price", "Цена крупный опт"),
    ("stock", "Остаток"),
    ("sku", "Артикул"),
    ("barcode", "Штрихкод"),
    ("cost_price", "Себестоимость"),
]

# Set by hand, these make the volume remember its markups (services/markups.py).
PRICE_KEYS = {"retail_price", "wholesale_price", "bulk_price", "cost_price"}

PRODUCT_TEXT_FIELDS = (
    "category",
    "longevity",
    "top_notes",
    "mid_notes",
    "base_notes",
    "description",
    "image_url",
)
HEADER_SCAN_ROWS = 15


def _norm_header(value: Any) -> str:
    s = str(value or "").strip().lower().replace("ё", "е").replace("_", " ")
    s = re.sub(r"[^\w\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


_ALIAS_LOOKUP = {
    _norm_header(alias): key for key, aliases in COLUMN_ALIASES.items() for alias in aliases
}


def _text(value: Any, max_len: int | None = None) -> str | None:
    if value is None:
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    s = re.sub(r"\s+", " ", str(value)).strip()
    if not s or s in {"-", "—", "nan", "None"}:
        return None
    return s[:max_len] if max_len else s


def normalize_gender(value: Any) -> Gender | None:
    s = (_text(value) or "").lower().replace("ё", "е")
    if not s:
        return None
    if "уни" in s or "unisex" in s or s in {"u", "у"}:
        return Gender.unisex
    if s.startswith("жен") or "women" in s or "woman" in s or "female" in s or s in {"ж", "f", "w"}:
        return Gender.female
    if s.startswith("муж") or "men" in s or "man" in s or "male" in s or s in {"м", "m"}:
        return Gender.male
    raise ValueError(f"не удалось распознать пол «{value}»")


def normalize_type(value: Any) -> str | None:
    s = _text(value)
    if s is None:
        return None
    low = s.lower().replace("ё", "е").replace(".", " ")
    low = re.sub(r"\s+", " ", low).strip()
    rules = [
        (("edp", "eau de parfum", "парфюмерная вода", "парф вода"), "EDP"),
        (("edt", "eau de toilette", "туалетная вода", "туал вода"), "EDT"),
        (("edc", "eau de cologne", "одеколон", "cologne"), "EDC"),
        (("extrait", "экстракт", "extract"), "Extrait"),
        (("parfum", "perfume", "духи", "парфюм"), "Parfum"),
    ]
    for needles, canonical in rules:
        if any(n == low or n in low for n in needles):
            return canonical
    return s[:32]


def parse_decimal(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    if isinstance(value, int | float | Decimal) and not isinstance(value, bool):
        return Decimal(str(value)).quantize(Decimal("0.01"))
    s = re.sub(r"[^\d.,-]", "", str(value))
    if not s or s in {"-", ".", ","}:
        return None
    if "," in s and "." in s:
        s = s.replace(",", "")
    elif "," in s:
        s = s.replace(",", ".") if re.fullmatch(r"-?\d+,\d{1,2}", s) else s.replace(",", "")
    try:
        d = Decimal(s).quantize(Decimal("0.01"))
    except InvalidOperation as e:
        raise ValueError(f"не число: «{value}»") from e
    if d < 0:
        raise ValueError(f"отрицательное значение: «{value}»")
    return d


def parse_barcodes(value: Any) -> list[str]:
    """One or several barcodes in a cell, separated by commas, semicolons or spaces."""
    text = _text(value)
    if not text:
        return []
    return list(dict.fromkeys(code[:64] for code in re.split(r"[,;\s]+", text) if code))


def parse_int(value: Any) -> int | None:
    d = parse_decimal(value)
    if d is None:
        return None
    if d != d.to_integral_value():
        raise ValueError(f"ожидалось целое число: «{value}»")
    return int(d)


TESTER_WORD = re.compile(r"(?<!\w)(?:tester|тестер)(?!\w)", re.IGNORECASE)
# The word together with the brackets or dash around it: "(тестер)", "- Tester", "[TESTER]".
TESTER_MARK = re.compile(
    r"\s*[-–—,/]?\s*[(\[]?\s*(?<!\w)(?:tester|тестер)(?!\w)\s*[)\]]?", re.IGNORECASE
)


def strip_tester(value: Any) -> tuple[Any, bool]:
    """("Coco Mademoiselle Tester", ...) -> ("Coco Mademoiselle", True). Numbers pass as is."""
    if not isinstance(value, str) or not TESTER_WORD.search(value):
        return value, False
    return TESTER_MARK.sub(" ", value).strip(" -–—,/"), True


def parse_tester(value: Any) -> bool | None:
    """The "Тестер" column: да / нет, тестер / товар. Empty = not said."""
    s = (_text(value) or "").lower().replace("ё", "е")
    if not s:
        return None
    if s in {"1", "да", "yes", "true", "y", "д", "+", "т"} or TESTER_WORD.search(s):
        return True
    if s in {"0", "нет", "no", "false", "n", "н", "-", "товар", "флакон", "оригинал", "original"}:
        return False
    raise ValueError(f"не удалось распознать, тестер ли это: «{value}» (да / нет)")


def parse_bool(value: Any) -> bool | None:
    s = (_text(value) or "").lower()
    if not s:
        return None
    if s in {"1", "да", "yes", "true", "y", "д", "+"}:
        return True
    if s in {"0", "нет", "no", "false", "n", "н", "-"}:
        return False
    raise ValueError(f"не удалось распознать да/нет: «{value}»")


# ---------- Reading ----------


def read_cells(
    content: bytes, filename: str, sheet: str | None = None
) -> list[tuple[int, list[Any]]]:
    """Every row of the sheet (the first one by default) as (excel_row_number, cells)."""
    if filename.lower().endswith(".csv"):
        text = _decode(content)
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        rows = list(csv.reader(io.StringIO(text), dialect))
    else:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb[sheet] if sheet else wb.active
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
    return [(i + 1, r) for i, r in enumerate(rows)]


def read_rows(
    content: bytes, filename: str, sheet: str | None = None
) -> tuple[list[tuple[int, list[Any]]], int]:
    """Return ([(excel_row_number, cells)], header_row_index_in_list)."""
    numbered = read_cells(content, filename, sheet)

    for idx, (_, cells) in enumerate(numbered[:HEADER_SCAN_ROWS]):
        keys = {_ALIAS_LOOKUP.get(_norm_header(c)) for c in cells}
        if {"brand", "name"} <= keys:
            return numbered, idx
    raise ValueError("Не найдена строка заголовков: нужны как минимум колонки «Бренд» и «Название»")


def _decode(content: bytes) -> str:
    for enc in ("utf-8-sig", "cp1251"):
        try:
            return content.decode(enc)
        except UnicodeDecodeError:
            continue
    return content.decode("utf-8", errors="replace")


# ---------- Import ----------


@dataclass
class _Stats:
    rows_total: int = 0
    rows_skipped: int = 0
    brands_created: int = 0
    products_created: int = 0
    products_updated: int = 0
    variants_created: int = 0
    variants_updated: int = 0
    tester_rows: int = 0
    barcodes_added: int = 0
    # Volumes whose stock the file's «Остаток» column would change (written or not).
    stock_changes: int = 0
    errors: list[ImportRowError] = field(default_factory=list)


def product_key(brand: Any, name: Any, ptype: Any) -> tuple[str, str, str]:
    """How a product is found: brand, name and type read the way a file cell is read, so a product
    typed in by hand ("Парфюмерная вода", a double space) is found by its exported row too."""
    return (
        (_text(brand) or "").lower(),
        (_text(name) or "").lower(),
        (normalize_type(ptype) or "").lower(),
    )


def products_by_key(db: Session) -> dict[tuple[str, str, str], Product]:
    """Every product by its key, with its brand and variants loaded."""
    stmt = select(Product).options(joinedload(Product.brand), selectinload(Product.variants))
    return {product_key(p.brand.name, p.name, p.type): p for p in db.scalars(stmt).unique()}


def import_catalog(
    db: Session,
    content: bytes,
    filename: str,
    sheet: str | None = None,
    dry_run: bool = False,
    user: User | None = None,
    stock: bool = True,
) -> ImportReport:
    """With `stock` false a stock column is only read for the report (`stock_changes`): the
    admin panel writes the file's stock only when the owner ticks it (receipts and counts own
    the stock, and a file's column may be stale)."""
    price_history.label(db, "Импорт Excel", user)
    rows, header_idx = read_rows(content, filename, sheet)
    header = rows[header_idx][1]
    columns: dict[str, int] = {}
    unmapped: list[str] = []
    # The suppliers' prices of an export are for reading: only their price lists set them.
    supplier_titles = {_norm_header(title) for _, title in supplier_columns(db)}
    for i, cell in enumerate(header):
        if _norm_header(cell) in supplier_titles:
            continue
        key = _ALIAS_LOOKUP.get(_norm_header(cell))
        if key and key not in columns:
            columns[key] = i
        elif _text(cell):
            unmapped.append(str(cell).strip())

    # Held (FOR KEY SHARE, id order) while the file is written: a brand merge waits for the import
    # instead of deleting a brand its new products are about to name.
    brand_rows = select(Brand).order_by(Brand.id)
    if not dry_run:
        brand_rows = brand_rows.with_for_update(key_share=True)
    brands = {(_text(b.name) or "").lower(): b for b in db.scalars(brand_rows)}
    tree = categories.load_tree(db)
    # New products of rows without a section: the file is a perfume list, as it used to be.
    default_section = categories.default_perfume_section(db)
    stock_column = "stock" in columns
    write_stock = stock and stock_column
    if write_stock and not dry_run:
        # The file's stock is absolute: lock every volume (in id order, as checkout does) before
        # reading them, so an order placed during the import is not overwritten by the file.
        db.execute(select(ProductVariant.id).order_by(ProductVariant.id).with_for_update())
    products = products_by_key(db)
    sku_owner: dict[str, ProductVariant] = {
        v.sku: v for v in db.scalars(select(ProductVariant).where(ProductVariant.sku.is_not(None)))
    }
    barcode_owner: dict[str, ProductVariant] = {
        b.code: b.variant
        for b in db.scalars(select(VariantBarcode).options(joinedload(VariantBarcode.variant)))
    }
    touched_products: set[int] = set()  # id() of products updated in this run

    st = _Stats()

    def cell(cells: list[Any], key: str) -> Any:
        i = columns.get(key)
        return cells[i] if i is not None and i < len(cells) else None

    for row_no, cells in rows[header_idx + 1 :]:
        if not any(_text(c) for c in cells):
            continue
        st.rows_total += 1
        try:
            raw_name, tester_in_name = strip_tester(cell(cells, "name"))
            raw_type, tester_in_type = strip_tester(cell(cells, "type"))
            raw_volume, tester_in_volume = strip_tester(cell(cells, "volume_ml"))
            tester = parse_tester(cell(cells, "is_tester"))
            if tester is None:
                tester = tester_in_name or tester_in_type or tester_in_volume
            decant = bool(parse_bool(cell(cells, "is_decant")))

            brand_name = _text(cell(cells, "brand"), 255)
            name = _text(raw_name, 255)
            if not brand_name or not name:
                raise ValueError("не заполнены бренд или название")

            ptype = normalize_type(raw_type)
            values = {f: _text(cell(cells, f)) for f in PRODUCT_TEXT_FIELDS}
            section_name = _text(cell(cells, "section"))
            section = categories.find(tree, section_name) if section_name else None
            if section_name and section is None:
                raise ValueError(
                    f"раздел «{section_name}» не найден: создайте его в админке («Разделы») "
                    f"или укажите путь, например «Макияж / Губы»"
                )
            # A photo that came with the code is in the bucket now (services/bottles.py).
            values["image_url"] = bottles.bucket_url(values["image_url"])
            if values["category"]:
                values["category"] = values["category"][:128]
            if values["longevity"]:
                values["longevity"] = values["longevity"][:64]
            gender = normalize_gender(cell(cells, "gender"))
            is_active = parse_bool(cell(cells, "is_active"))

            volume = parse_int(raw_volume)
            option = " ".join((_text(cell(cells, "option")) or "").split())[:64]
            retail = parse_decimal(cell(cells, "retail_price"))
            wholesale = parse_decimal(cell(cells, "wholesale_price"))
            bulk = parse_decimal(cell(cells, "bulk_price"))
            file_stock = parse_int(cell(cells, "stock"))
            sku = _text(cell(cells, "sku"), 64)
            barcodes = parse_barcodes(cell(cells, "barcode"))
            cost = parse_decimal(cell(cells, "cost_price"))
            if volume is not None and volume <= 0:
                raise ValueError("объём должен быть больше нуля")
        except ValueError as e:
            st.errors.append(ImportRowError(row=row_no, error=str(e)))
            st.rows_skipped += 1
            continue
        if tester:
            st.tester_rows += 1

        # Brand
        brand = brands.get(brand_name.lower())
        if brand is None:
            brand = Brand(name=brand_name)
            db.add(brand)
            brands[brand_name.lower()] = brand
            st.brands_created += 1

        # Product
        key = (brand_name.lower(), name.lower(), (ptype or "").lower())
        product = products.get(key)
        if product is None:
            placed = section or default_section
            product = Product(
                brand=brand,
                name=name,
                type=ptype,
                gender=gender,
                category_id=placed.id if placed else None,
                **values,
            )
            if is_active is not None:
                product.is_active = is_active
            db.add(product)
            products[key] = product
            touched_products.add(id(product))
            st.products_created += 1
        else:
            changed = False
            section_id = section.id if section else None
            fields = {**values, "gender": gender, "is_active": is_active, "category_id": section_id}
            for f, v in fields.items():
                if v is not None and getattr(product, f) != v:
                    setattr(product, f, v)
                    changed = True
            if changed and id(product) not in touched_products:
                touched_products.add(id(product))
                st.products_updated += 1

        # Variant: the bottle and the tester of one volume are two variants; a variant is a
        # volume, an option («Чёрная») or both. A row without either is about the product
        # alone, except outside perfumes, where it is the product's only variant when the row
        # has a price or the product has such a variant (a bag).
        node = tree.by_id.get(product.category_id) if product.category_id else None
        kind = node.kind if node is not None else CategoryKind.perfume
        variant = next(
            (
                v
                for v in product.variants
                if v.volume_ml == volume
                and v.option.lower() == option.lower()
                and v.is_tester == tester
                and v.is_decant == decant
            ),
            None,
        )
        if (
            volume is None
            and not option
            and (kind == CategoryKind.perfume or (variant is None and retail is None))
        ):
            continue
        what = volume_label(volume, tester, option, decant) or "вариант"
        try:
            categories.check_variant(kind, volume, option, tester, decant)
        except ValueError as e:
            st.errors.append(ImportRowError(row=row_no, error=f"{what}: {e}"))
            continue
        if sku and sku in sku_owner and sku_owner[sku] is not variant:
            st.errors.append(
                ImportRowError(row=row_no, error=f"артикул {sku} уже занят — артикул не сохранён")
            )
            sku = None
        if variant is None:
            try:
                check_price_order(retail, wholesale, bulk)
            except ValueError as e:
                st.errors.append(ImportRowError(row=row_no, error=f"{what}: {e}"))
                continue
            if retail is None:
                st.errors.append(
                    ImportRowError(row=row_no, error=f"{what} пропущен: не указана розничная цена")
                )
                continue
            variant = ProductVariant(
                volume_ml=volume,
                option=option,
                is_tester=tester,
                is_decant=decant,
                retail_price=retail,
                wholesale_price=wholesale,
                bulk_price=bulk,
                cost_price=cost,
                stock=0,
                sku=sku,
                # A volume without a price stays hidden until it is priced: it would be sold for
                # nothing (services/decants.py).
                is_active=bool(retail),
            )
            markups.remember(variant)
            product.variants.append(variant)
            if not variant.is_active:
                st.errors.append(
                    ImportRowError(
                        row=row_no,
                        error=f"{what}: цена 0 ₸ — объём создан скрытым; задайте цену и включите "
                        "«Показывать на сайте»",
                    )
                )
            if file_stock:
                st.stock_changes += 1
                if write_stock:
                    set_stock(
                        db, variant, file_stock, StockReason.import_, user=user, note=filename[:255]
                    )
            st.variants_created += 1
        else:
            updates = {
                "retail_price": retail,
                "wholesale_price": wholesale,
                "bulk_price": bulk,
                "stock": file_stock if write_stock else None,
                "sku": sku,
                "cost_price": cost,
            }
            new = {k: v for k, v in updates.items() if v is not None}
            merged = {k: new.get(k, getattr(variant, k)) for k in updates}
            try:
                check_price_order(
                    merged["retail_price"], merged["wholesale_price"], merged["bulk_price"]
                )
            except ValueError as e:
                st.errors.append(ImportRowError(row=row_no, error=f"{what}: {e}"))
                continue
            if "stock" in new and new["stock"] != variant.stock and variant.stock < 0:
                # A minus is what customers are owed by their orders: a file doesn't know them.
                st.errors.append(
                    ImportRowError(
                        row=row_no,
                        error=f"{what}: остаток не изменён — {-variant.stock} шт. ждут клиенты "
                        "по заказам; пришедший товар оформите «Приёмкой»",
                    )
                )
                del new["stock"]
            if file_stock is not None and file_stock != variant.stock and variant.stock >= 0:
                st.stock_changes += 1
            if variant.is_active and merged["retail_price"] <= 0:
                # A volume shown at 0 ₸ would be sold for nothing (customers don't see one, the
                # till refuses it): hide it and say so, the owner prices it and shows it again.
                new["is_active"] = False
                st.errors.append(
                    ImportRowError(
                        row=row_no,
                        error=f"{what}: цена 0 ₸ — объём скрыт с сайта; задайте цену и снова "
                        "включите «Показывать на сайте»",
                    )
                )
            changed = {k for k, v in new.items() if getattr(variant, k) != v}
            if changed:
                new_stock = new.pop("stock", None)
                if new_stock is not None:
                    set_stock(
                        db, variant, new_stock, StockReason.import_, user=user, note=filename[:255]
                    )
                for k, v in new.items():
                    setattr(variant, k, v)
                if changed & PRICE_KEYS:
                    markups.remember(variant)
                st.variants_updated += 1
        if sku:
            sku_owner[sku] = variant
        for code in barcodes:
            owner = barcode_owner.get(code)
            if owner is None:
                variant.barcodes.append(VariantBarcode(code=code))
                barcode_owner[code] = variant
                st.barcodes_added += 1
            elif owner is not variant:
                st.errors.append(
                    ImportRowError(
                        row=row_no, error=f"штрихкод {code} уже у другого товара — не сохранён"
                    )
                )

    if dry_run:
        db.rollback()
    else:
        db.commit()

    return ImportReport(
        dry_run=dry_run,
        rows_total=st.rows_total,
        rows_skipped=st.rows_skipped,
        brands_created=st.brands_created,
        products_created=st.products_created,
        products_updated=st.products_updated,
        variants_created=st.variants_created,
        variants_updated=st.variants_updated,
        tester_rows=st.tester_rows,
        barcodes_added=st.barcodes_added,
        stock_column=stock_column,
        stock_changes=st.stock_changes,
        stock_written=write_stock and not dry_run,
        errors=st.errors,
        unmapped_columns=unmapped,
    )


# fmt: off
TEMPLATE_ROWS: list[dict[str, Any]] = [
    {
        "brand": "Chanel", "name": "Coco Mademoiselle", "section": "Парфюмерия", "type": "EDP",
        "category": "Шипровые",
        "gender": "Женский", "longevity": "Стойкий", "top_notes": "Апельсин, бергамот",
        "mid_notes": "Роза, жасмин", "base_notes": "Пачули, ветивер",
        "description": "Описание аромата", "volume_ml": 50, "is_tester": "нет",
        "retail_price": 65000, "wholesale_price": 55000, "bulk_price": 50000, "stock": 10,
        "sku": "CH-CM-50",
    },
    {
        "brand": "Chanel", "name": "Coco Mademoiselle", "type": "EDP", "volume_ml": 100,
        "is_tester": "нет", "retail_price": 95000, "wholesale_price": 82000,
        "bulk_price": 76000, "stock": 5, "sku": "CH-CM-100",
    },
    {
        "brand": "Chanel", "name": "Coco Mademoiselle", "type": "EDP", "volume_ml": 100,
        "is_tester": "да", "retail_price": 80000, "wholesale_price": 70000,
        "bulk_price": 65000, "stock": 3, "sku": "CH-CM-100-T",
    },
    {
        "brand": "Clinique", "name": "Moisture Surge 100H", "section": "Уход за лицом / Кремы",
        "description": "Увлажняющий гель-крем", "volume_ml": 50, "is_tester": "нет",
        "retail_price": 24000, "wholesale_price": 20000, "bulk_price": 18000, "stock": 6,
        "sku": "CL-MS-50",
    },
    {
        "brand": "Kyko", "name": "Косметичка дорожная", "section": "Аксессуары",
        "description": "Без объёма: варианты по цвету", "option": "Чёрная",
        "retail_price": 9000, "stock": 4, "sku": "KY-BAG-BLK",
    },
    {
        "brand": "Kyko", "name": "Косметичка дорожная", "section": "Аксессуары",
        "option": "Бежевая", "retail_price": 9000, "stock": 2, "sku": "KY-BAG-BEI",
    },
]
# fmt: on


def build_template() -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Каталог"
    ws.append([title for _, title in TEMPLATE_COLUMNS])
    for row in TEMPLATE_ROWS:
        ws.append([row.get(key, "") for key, _ in TEMPLATE_COLUMNS])
    for col in ws.columns:
        ws.column_dimensions[col[0].column_letter].width = 18
    return sheets.to_bytes(wb)


# ---------- Export ----------

# The catalog as the importer reads it: edit the file and import it back. Stock is left out:
# receipts and stock counts change it, and an old file must not overwrite it. The cost stands
# next to the three prices: the four numbers are edited together, and each volume remembers
# its markups from them (services/markups.py). Before them, each supplier's price
# (``supplier_columns``), which the importer skips.
EXPORT_COLUMNS = [
    *(c for c in TEMPLATE_COLUMNS if c[0] not in {"stock", "cost_price", *PRICE_KEYS}),
    ("cost_price", "Себестоимость"),
    *(c for c in TEMPLATE_COLUMNS if c[0] in {"retail_price", "wholesale_price", "bulk_price"}),
    ("is_active", "Активен"),
]
GENDER_TITLES = {Gender.female: "Женский", Gender.male: "Мужской", Gender.unisex: "Унисекс"}


def supplier_columns(db: Session) -> list[tuple[str, str]]:
    """A column per supplier, the main one first: «Цена Канат», «Цена Эрик»."""
    suppliers = db.scalars(select(Supplier).order_by(Supplier.is_main.desc(), Supplier.name))
    return [(f"supplier_{s.id}", f"Цена {s.name}") for s in suppliers]


def supplier_column_clash(name: str) -> str | None:
    """The import column a supplier's export column «Цена {name}» would read as (the importer
    skips supplier columns, so that column would stop importing), or None."""
    title = _norm_header(f"Цена {name}")
    if title in _ALIAS_LOOKUP:
        return title
    if title in {_norm_header(t) for _, t in EXPORT_COLUMNS}:
        return title
    return None


def export_columns(db: Session) -> list[tuple[str, str]]:
    cost = EXPORT_COLUMNS.index(("cost_price", "Себестоимость"))
    return [*EXPORT_COLUMNS[:cost], *supplier_columns(db), *EXPORT_COLUMNS[cost:]]


def _number(value: Decimal | None) -> int | float | None:
    if value is None:
        return None
    return int(value) if value == value.to_integral_value() else float(value)


def export_rows(
    db: Session, where: Sequence[Any] = (), only_without_barcode: bool = False
) -> list[dict[str, Any]]:
    """One row per variant (a product without variants gets one row), in import format.

    `where` narrows the products (the filters of the products list); with `only_without_barcode`
    only the volumes that have no barcode yet are written.
    """
    products = db.scalars(
        select(Product)
        .join(Product.brand)
        .where(*where)
        .options(
            contains_eager(Product.brand),
            selectinload(Product.variants).selectinload(ProductVariant.barcodes),
        )
        .order_by(Brand.name, Product.name, Product.id)
    )
    supplier_prices: dict[int, dict[str, Decimal]] = {}
    for variant_id, supplier_id, price in db.execute(
        select(SupplierPrice.variant_id, SupplierPrice.supplier_id, SupplierPrice.price)
    ):
        supplier_prices.setdefault(variant_id, {})[f"supplier_{supplier_id}"] = price
    tree = categories.load_tree(db)
    rows: list[dict[str, Any]] = []
    for p in products:
        base = {
            "brand": p.brand.name,
            "name": p.name,
            "section": tree.full_name(p.category_id) if p.category_id else None,
            "type": p.type,
            "gender": GENDER_TITLES.get(p.gender) if p.gender else None,
            "is_active": "да" if p.is_active else "нет",
            **{f: getattr(p, f) for f in PRODUCT_TEXT_FIELDS},
        }
        variants = sorted(
            p.variants, key=lambda v: (v.is_decant, v.volume_ml or 0, v.option, v.is_tester)
        )
        if only_without_barcode:
            variants = [v for v in variants if not v.barcodes]
            if not variants:
                continue
        if not variants:
            rows.append(base)
        for v in variants:
            rows.append(
                {
                    **base,
                    "volume_ml": v.volume_ml,
                    "option": v.option or None,
                    "is_tester": "да" if v.is_tester else "нет",
                    "is_decant": "да" if v.is_decant else "нет",
                    "retail_price": _number(v.retail_price),
                    "wholesale_price": _number(v.wholesale_price),
                    "bulk_price": _number(v.bulk_price),
                    "cost_price": _number(v.cost_price),
                    **{k: _number(price) for k, price in supplier_prices.get(v.id, {}).items()},
                    "sku": v.sku,
                    "barcode": ", ".join(b.code for b in v.barcodes) or None,
                }
            )
    return rows


def build_export(
    db: Session, where: Sequence[Any] = (), only_without_barcode: bool = False
) -> bytes:
    columns = export_columns(db)
    wb = Workbook()
    ws = wb.active
    ws.title = "Каталог"
    ws.append([title for _, title in columns])
    for row in export_rows(db, where, only_without_barcode):
        ws.append([row.get(key) for key, _ in columns])
    ws.freeze_panes = "C2"
    for col in ws.columns:
        ws.column_dimensions[col[0].column_letter].width = 18
    # Long barcodes as text: Excel shows a number column as 4,6E+12 and drops leading zeros.
    barcode_col = [key for key, _ in columns].index("barcode") + 1
    for (cell,) in ws.iter_rows(min_row=2, min_col=barcode_col, max_col=barcode_col):
        cell.number_format = "@"
    return sheets.to_bytes(wb)
