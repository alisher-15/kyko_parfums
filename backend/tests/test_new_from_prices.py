# ruff: noqa: E501
"""scripts/new_from_prices.py: price list lines the shop lacks → files for the admin's own tools."""

import importlib.util
import sys
from decimal import Decimal
from pathlib import Path

import pytest
from openpyxl import load_workbook
from sqlalchemy import select

from app.models import PriceFormat, Product, ProductVariant, Supplier
from app.services import suppliers as svc
from app.services.importer import import_catalog
from app.services.price_lists import read_price_list
from tests.test_suppliers import erik_file, kanat_file

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "new_from_prices.py"
spec = importlib.util.spec_from_file_location("new_from_prices", SCRIPT)
nfp = importlib.util.module_from_spec(spec)
sys.modules["new_from_prices"] = nfp
spec.loader.exec_module(nfp)

BRANDS = nfp.Brands(["Afnan", "Dolce&Gabbana", "Dior", "Montale", "Paco Rabanne"])


def parse(text: str, tester: bool = False):
    return nfp.parse_line(text, BRANDS, tester)


@pytest.mark.parametrize(
    ("line", "brand", "name", "ptype", "volume", "tester", "gender"),
    [
        ("AFNAN 9 PM REBEL U EdP 100 TESTER", "Afnan", "9 PM REBEL", "EDP", 100, True, "Унисекс"),
        ("Afnan Mirsaal of Trust M EdP 90 (cпец.цена)", "Afnan", "Mirsaal of Trust", "EDP", 90, False, "Мужской"),
        ("AFNAN HER HIGHNESS (BLACK) edp (L) 100ML", "Afnan", "HER HIGHNESS BLACK", "EDP", 100, False, "Женский"),
        ("Dolce&Gabbana Light Blue M 100 EdT(спец.цена)", "Dolce&Gabbana", "Light Blue", "EDT", 100, False, "Мужской"),
        ("DOLCE GABANA LIGHT BLUE edt (L) 100ml TEST W/CAP FR", "Dolce&Gabbana", "LIGHT BLUE", "EDT", 100, True, "Женский"),
        ("CHRISTIAN DIOR SAUVAGE M EdT 100 TESTER", "Dior", "SAUVAGE", "EDT", 100, True, "Мужской"),
        ("Montale LUCKY CANDY (U) EdP 100 (cпец,цена)", "Montale", "LUCKY CANDY", "EDP", 100, False, "Унисекс"),
        ("Montale ROSES MUSK 50ml EDP", "Montale", "ROSES MUSK", "EDP", 50, False, None),
        ("Montale intense ROSES MUSK extrait de parfum (L) 50ml", "Montale", "intense ROSES MUSK", "Extrait", 50, False, "Женский"),
        ("P- RAB 1 MILLION edt (M) 100ml TEST FR", "Paco Rabanne", "1 MILLION", "EDT", 100, True, "Мужской"),
    ],
)  # fmt: skip
def test_a_line_is_read_into_its_parts(line, brand, name, ptype, volume, tester, gender):
    p = parse(line)
    assert (p.brand, p.name, p.type, p.volume, p.tester, p.gender) == (
        brand,
        name,
        ptype,
        volume,
        tester,
        gender,
    )
    assert p.skip is None


@pytest.mark.parametrize(
    ("line", "why"),
    [
        ("Пробник Montale CANDY ROSE (L) EdP 2ml", "пробник"),
        ("AFNAN SUPREMACY SILVER M EdP 100 +100 A/B+100 S/G", "набор"),
        ("MONT BLANC EXPLORER PLATINUM edp (M) 4,5ml", "дробный"),
        ("GUCCI FLORA GORGEOUS ORCHID edp (L) 150ml REFILL (без спрей)", "не парфюм"),
        ("VS Love Spell SPLASH MIST 250 ml (Распродажа)", "не парфюм"),
    ],
)
def test_what_is_not_a_bottle_of_perfume_is_left_out(line, why):
    assert why in (parse(line).skip or "")


def test_a_gender_mark_after_a_number_is_not_millilitres():
    # «H24 M EdT 100»: the M is the gender, and 24 belongs to the name.
    p = parse("Dior H24  M EdT 100")
    assert (p.name, p.volume, p.gender) == ("H24", 100, "Мужской")


def test_new_products_are_made_by_the_admin_panels_own_tools(db, tmp_path):
    """The generated files: the import creates the products, the links file links the lines, and
    the price lists then match every line they name (nothing to do by hand)."""
    kanat = Supplier(name="Канат", is_main=True, price_format=PriceFormat.usd_1c)
    erik = Supplier(name="Эрик", price_format=PriceFormat.barcode_kzt)
    db.add_all([kanat, erik])
    # The shop has Afnan Era Gold (100 ml) but not its tester, nor the other products.
    import_catalog(
        db,
        _sheet(
            [
                ["Бренд", "Название", "Тип", "Объём, мл", "Тестер", "Розничная цена"],
                ["Afnan", "Era Gold", "EDP", 100, "нет", 10000],
                ["Montale", "Other Oud", "EDP", 50, "нет", 20000],
            ]
        ),
        "shop.xlsx",
    )
    db.commit()

    kanat_xlsx = tmp_path / "kanat.xlsx"
    kanat_xlsx.write_bytes(
        kanat_file(
            [
                ("AFNAN Era Gold U EdP 100 TESTER", 5000),
                ("AFNAN 9 PM REBEL U EdP 100 (cпец.цена)", 10000),
                ("Montale LUCKY CANDY (U) EdP 100", 20000),
            ]
        )
    )
    erik_xlsx = tmp_path / "erik.xlsx"
    erik_xlsx.write_bytes(erik_file([("3760260457026", "Montale LUCKY CANDY 100ml EDP", 21000)]))
    out = tmp_path / "out"
    nfp.run(kanat_xlsx, erik_xlsx, out)

    names = {p.name for p in db.scalars(select(Product))}
    assert names == {"Era Gold", "Other Oud"}  # the script reads the shop and writes nothing to it

    rows = list(load_workbook(out / "catalog_import.xlsx").active.iter_rows(values_only=True))
    header, body = rows[0], rows[1:]
    by_name = {r[1]: dict(zip(header, r, strict=True)) for r in body if r[2]}
    new = by_name["9 PM Rebel"]
    assert new["Бренд"] == "Afnan" and new["Тип"] == "EDP" and new["Объём, мл"] == 100
    assert new["Активен"] == "нет"  # no photo yet: hidden
    assert (new["Себестоимость"], new["Розничная цена"]) == (10000, 16000)
    assert (new["Оптовая цена"], new["Цена крупный опт"]) == (13000, 12000)
    # One product from both suppliers: Канат's price is the cost, Эрик's barcode is kept.
    candy = by_name["Lucky Candy"]
    assert (candy["Себестоимость"], candy["Штрихкод"]) == (20000, "3760260457026")
    # The tester of a product the shop has is a new volume of it, with nothing else touched.
    tester = next(r for r in body if r[1] == "Era Gold")
    assert dict(zip(header, tester, strict=True))["Тестер"] == "да"
    assert tester[header.index("Активен")] is None

    report = import_catalog(db, (out / "catalog_import.xlsx").read_bytes(), "new.xlsx")
    db.commit()
    assert (report.products_created, report.variants_created, report.errors) == (2, 3, [])
    for supplier, file in ((kanat, "links_kanat.xlsx"), (erik, "links_erik.xlsx")):
        path = out / file
        if path.exists():
            svc.import_links(db, supplier, path.read_bytes(), file)
    db.commit()

    for supplier, path in ((kanat, kanat_xlsx), (erik, erik_xlsx)):
        lines = read_price_list(supplier.price_format, path.read_bytes(), path.name)
        plan = svc.plan_price_list(db, supplier, lines)
        assert [m.line.text for m in plan.matches if m.variant is None] == []
        assert plan.changes == [] or all(c.cost_new == c.cost_old for c in plan.changes)
    variant = db.scalar(select(ProductVariant).where(ProductVariant.retail_price == Decimal(16000)))
    assert variant is not None


def _sheet(rows: list[list]) -> bytes:
    from tests.test_suppliers import _xlsx

    return _xlsx(rows)
