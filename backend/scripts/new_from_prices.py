"""One-time helper: the supplier price list lines that the shop doesn't have yet → files for the
admin panel's own tools. Read-only: it never writes to the database.

    python scripts/new_from_prices.py --kanat PRICE.xlsx --erik PRAIS.xlsx --out /tmp/new

It reads each price list (``services/price_lists``), matches every line the way an upload does
(a link, else the barcode), and parses the lines left over: brand, name, type (EDP/EDT…), volume,
tester. Each one is then looked up among the shop's products of that brand, and falls in one of:

* ``link``     the shop has this volume, only the line was never linked → «Сопоставление» file;
* ``variant``  the product is there, this volume or tester is not → «Импорт Excel» row + link;
* ``new``      no such product → «Импорт Excel» rows (hidden until it has a photo) + link;
* ``review``   too uncertain (a near-duplicate name, no volume, a type clash) → looked at by hand;
* ``skip``     not a bottle of perfume: sets, samples (a fractional volume), mists, refills.

Output (all in ``--out``): ``catalog_import.xlsx`` (the import's own columns: costs and the three
prices by the shop's usual markups, new products hidden), ``links_kanat.xlsx`` and
``links_erik.xlsx`` (the links file of «Поставщики»), ``review.xlsx`` (every decision, one sheet
per kind) and ``summary.txt``. After the catalog import, the links are uploaded, then the price
lists themselves: they now match, so the suppliers' prices and costs follow as usual.
"""

from __future__ import annotations

import argparse
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from difflib import SequenceMatcher, get_close_matches
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from openpyxl import Workbook  # noqa: E402
from sqlalchemy import select  # noqa: E402
from sqlalchemy.orm import joinedload, selectinload  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models import Brand, Product, Supplier  # noqa: E402
from app.services import sheets  # noqa: E402
from app.services import suppliers as svc  # noqa: E402
from app.services.price_lists import PriceLine, read_price_list_with_skips  # noqa: E402

MARKUPS = (Decimal(60), Decimal(30), Decimal(20))  # retail, wholesale, bulk: the shop's own
SAME = 0.95  # a name this alike is the same product
MAX_ML = 500  # bigger is oil by weight, a refill canister…

# Names the suppliers shorten, as the shop writes the brand.
BRAND_ALIASES = {
    "a banderos": "Antonio Banderas",
    "banderos": "Antonio Banderas",
    "c herrera": "Carolina Herrera",
    "c k": "Calvin Klein",
    "calvin klain": "Calvin Klein",
    "bvl": "Bvlgari",
    "h baldesarini": "Baldessarini",
    "baldesarini": "Baldessarini",
    "dolce gabana": "Dolce&Gabbana",
    "d g": "Dolce&Gabbana",
    "salvatore": "Salvatore Ferragamo",
    "mont blanc": "Montblanc",
    "francis krkdjian": "Maison Francis Kurkdjian",
    "francis kurkdjian": "Maison Francis Kurkdjian",
    "mfk": "Maison Francis Kurkdjian",
    "ysl": "Yves Saint Laurent",
    "narciso rodriges": "Narciso Rodriguez",
    "christian dior": "Dior",
    "attar": "ATTAR Collection",
    "boss": "Hugo Boss",
    "thierry mugler": "Mugler",
    "lattafa": "Lattafa Perfumes",
    "alexsandre j": "Alexandre J",
    "clive cristian": "Clive Christian",
    "franck olivier": "Franck Oliver",
    "sospiro perfumes": "Sospiro",
    "roja": "Roja Parfums",
    "jpg": "Jean Paul Gaultier",
    "c herera": "Carolina Herrera",
    "memo": "Memo Paris",
    "tiffany": "Tiffany & Co",
    "viktor rolf": "Viktor & Rolf",
    "victoria secret": "Victoria's Secret",
    "hfc": "HFC Perfumes",
    "hugo": "Hugo Boss",
    "hb": "Hugo Boss",
    "j del pozo": "Jesus Del Pozo",
    "jmc": "Jimmy Choo",
    "p rab": "Paco Rabanne",
    "p rabanne": "Paco Rabanne",
    "paco": "Paco Rabanne",
    "tomford": "Tom Ford",
    "xerjof": "Xerjoff",
    "y s l": "Yves Saint Laurent",
    "killan": "Kilian",
    "isseymiyake": "Issey Miyake",
    "j has a gun": "Juliette Has A Gun",
    "francis kurkdjan": "Maison Francis Kurkdjian",
    "t c escentric": "Escentric Molecules",
    "ormonde jayne": "Ormonde Perfumes",
    "ormonde": "Ormonde Perfumes",
    "vertus": "Vertus Perfumes",
    "hormone": "Hormone Paris",
    "orta parisi": "Orto Parisi",
    "ucob": "Benetton",
    "french avenue": "French Avenue",
    "henry perfumery lab": "Henry Perfumery Lab",
    "max philip": "Max Philip",
    "widian": "Widian",
    "floraiku": "Floraiku",
    "twc": "TWC",
}
# Brand and word that stand for the shop's brand and product («HALLOWEEN» is Jesus Del Pozo's).
LINE_PREFIX = {"halloween": "Jesus Del Pozo Halloween"}
# Products named with the brand's short form in front.
PRODUCT_PREFIXES = {
    "Hugo Boss": ["boss", "hugo"],
    "Yves Saint Laurent": ["ysl"],
    "Jimmy Choo": ["jmc jimmy choo", "jmc"],
}
# Brands the price lists have and the shop has not yet; named here once they were looked at.
NEW_BRANDS = [
    "Adidas", "JHG", "French Avenue", "Henry Perfumery Lab", "Max Philip", "TWC", "Widian",
    "Floraiku",
]  # fmt: skip

CYR_TO_LAT = str.maketrans("аеорсухАЕОРСУХВКМНТ", "aeopcyxAEOPCYXBKMHT")
GENDER = {"m": "Мужской", "l": "Женский", "w": "Женский", "f": "Женский", "u": "Унисекс"}
# A bracket with one of these says nothing about the perfume.
NOISE_WORDS = re.compile(
    r"спец|распрод|eur\b|new|air ?bag|крышк|w/?o?\s?cap|без|нов|под\s|refill|рефил|"
    r"limited|l/e|пробник|ae\b|fr\b|it\b|es\b|ch\b|kr\b|rr\b",
    re.IGNORECASE,
)
NOT_PERFUME = re.compile(
    r"\b(mist|splash|lotion|cream|крем|deo|deodorant|дезодорант|shower|gel|гель|soap|мыло|"
    r"hair|candle|свеч|шампунь|масл|oil|set|набор|gift|подароч|travel|refill|refil\w*|"
    r"рефил\w*|запаск\w*|stick|стик)\b|мг\b|mg\b|кг\b",
    re.IGNORECASE,
)
TESTER = re.compile(
    r"(?<![\w])(tester|test|тестер|тест)(?![\w])|(?<=[а-яa-z])TESTER", re.IGNORECASE
)
CAP = re.compile(r"\bw/?o?\s?/?\s?cap\b|с крышкой|без крышки", re.IGNORECASE)
VOLUME_ML = re.compile(r"(\d+(?:[.,]\d+)?)\s*(?:ml|мл)\b", re.IGNORECASE)
NUMBER = re.compile(r"(?<![\w.,])(\d+(?:[.,]\d+)?)(?![\w])")
TYPE_RULES = [
    (
        r"\bextr?(?:ai|a|i)t(?:\s+de\s+parf(?:um)?)?\b|\bex(?:t|tr)?dp\b|\belixir de parfum\b",
        "Extrait",
    ),
    (r"\bedp\b|\bedpl\b|\beau de parfum\b", "EDP"),
    (r"\bedt\b|\beau de toilette\b", "EDT"),
    (r"\bedc\b|\beau de cologne\b|\bcologne\b", "EDC"),
    (r"\bparfum[e]?\b", "Parfum"),
]


def fold(s: str) -> str:
    """Letters and digits only, lower case, no accents: how names are compared."""
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def unmix(text: str) -> str:
    """A Latin word with one Cyrillic look-alike letter («edр» with a Cyrillic р) is Latin."""
    out = []
    for word in text.split(" "):
        has_cyr = bool(re.search(r"[а-яА-Я]", word))
        has_lat = bool(re.search(r"[a-zA-Z]", word))
        out.append(word.translate(CYR_TO_LAT) if has_cyr and has_lat else word)
    return " ".join(out)


@dataclass
class Parsed:
    text: str
    brand: str | None = None
    brand_how: str = ""  # "exact" | "alias" | "fuzzy" | "guess"
    name: str = ""
    type: str | None = None
    volume: int | None = None
    tester: bool = False
    gender: str | None = None
    skip: str | None = None  # why it isn't a perfume bottle we sell
    notes: list[str] = field(default_factory=list)


class Brands:
    """The shop's brands, and how a line's first words name one of them."""

    def __init__(self, names: list[str]):
        self.by_key = {fold(n): n for n in names}
        self.aliases = {fold(k) for k in BRAND_ALIASES}
        for key, target in BRAND_ALIASES.items():
            self.by_key[fold(key)] = self.by_key.get(fold(target), target)
        for name in NEW_BRANDS:
            self.by_key.setdefault(fold(name), name)
        self.new = {fold(n) for n in NEW_BRANDS} - {fold(n) for n in names}
        self.keys_by_len: dict[int, list[str]] = defaultdict(list)
        for k in self.by_key:
            self.keys_by_len[len(k.split())].append(k)

    def find(self, tokens: list[str]) -> tuple[str, int, str] | None:
        """(brand name, how many tokens it takes, how it was found)."""
        for n in (4, 3, 2, 1):
            if len(tokens) < n:
                continue
            joined = " ".join(tokens[:n])
            if joined in self.by_key:
                brand = self.by_key[joined]
                how = "alias" if joined in self.aliases else "exact"
                return brand, n, how
        for n in (3, 2, 1):
            if len(tokens) < n:
                continue
            joined = " ".join(tokens[:n])
            pool = self.keys_by_len.get(n, [])
            close = get_close_matches(joined, pool, n=1, cutoff=0.9 if n > 1 else 0.93)
            if close:
                return self.by_key[close[0]], n, "fuzzy"
        return None


def parse_line(text: str, brands: Brands, marked_tester: bool = False) -> Parsed:
    p = Parsed(text)
    s = unmix(" ".join(text.split()))
    for head, replacement in LINE_PREFIX.items():
        if s.lower().startswith(head + " "):
            s = replacement + s[len(head) :]
    p.tester = marked_tester
    if re.match(r"\s*пробник", s, re.IGNORECASE):
        p.skip = "пробник"
        s = re.sub(r"^\s*пробник\s*", "", s, flags=re.IGNORECASE)
    s = s.replace('"', " ").replace("`", "'").replace("№", "No ")
    # «EdP100», «50ml»: letters stuck to a number.
    s = re.sub(r"(?i)\b(edp|edt|edc|ml|мл)(\d)", r"\1 \2", s)
    s = re.sub(r"(?i)(\d)\s*(ml|мл)\b", r"\1 ml", s)
    s = re.sub(r"(?i)(\d)m\b", r"\1 ml", s)  # «50m», but not «H24 M» (a gender mark)

    # Brackets: (M) is the gender, a tester mark or a note is dropped, a single word (a colour)
    # stays in the name.
    def bracket(m: re.Match) -> str:
        inner = m.group(1).strip()
        if re.fullmatch(r"[MLWUFH]", inner, re.IGNORECASE):
            p.gender = GENDER.get(inner.lower(), p.gender)
            return " "
        if TESTER.search(inner):
            p.tester = True
            return " "
        if re.fullmatch(r"\d+(?:[.,]\d+)?\s*(?:ml|мл)?", inner, re.IGNORECASE):
            return f" {inner} "
        if (
            re.fullmatch(r"[IVX]{1,4}|[A-Za-zА-Яа-я]{3,14}", inner)
            and not NOISE_WORDS.search(inner)
            and not TESTER.search(inner)
        ):
            return f" {inner} "
        return " "

    s = re.sub(r"\(([^()]*)\)", bracket, s)
    if TESTER.search(s):
        p.tester = True
        s = TESTER.sub(" ", s)
    s = CAP.sub(" ", s)
    s = re.sub(r"[!]+", " ", s)
    s = " ".join(s.split())

    # Sets and bundles: «100+S/G100+B/L 100», «65 +15 ml», «50 ml + edp 10ml SET».
    if re.search(r"\d\s*(?:ml|мл)?\s*\+|\+\s*\w", s, re.IGNORECASE) and not p.skip:
        p.skip = "набор / комплект"
    if NOT_PERFUME.search(s) and not p.skip:
        p.skip = "не парфюм во флаконе (" + NOT_PERFUME.search(s).group(0).lower() + ")"

    # The type is looked for in the whole line, then the line is cut after the volume: what
    # follows it (a country, «NEW», a comparison) is not the name.
    tail = ""
    m = list(VOLUME_ML.finditer(s))
    if not m:
        m = [x for x in NUMBER.finditer(s)][-1:]
    vol_text = None
    if m:
        vol_text = m[-1].group(1)
        tail = s[m[-1].end() :]
        s = s[: m[-1].start()]
    for pattern, canonical in TYPE_RULES:
        pat = re.compile(pattern, re.IGNORECASE)
        found_in_tail = pat.search(tail)
        if canonical == "Parfum":
            # A bare «Parfum» is the type only next to the volume or the gender mark, not a word
            # inside the name («Le Male Le Parfum Intense»).
            in_name = re.search(r"(?i)\bparfume?\b\s*(?:[MLWUF]\s*)?$", s)
            if in_name or found_in_tail:
                p.type = canonical
                if in_name:
                    s = s[: in_name.start()] + re.sub(r"(?i)\bparfume?\b", " ", in_name.group(0))
                break
            continue
        if pat.search(s) or found_in_tail:
            p.type = canonical
            s = pat.sub(" ", s)
            break
    if p.type is None and re.search(r"(?i)\bess\w*dp\b|\bess\w* de parfum\b", s + " " + tail):
        p.notes.append("тип «Essence de Parfum»: проверьте")
        s = re.sub(r"(?i)\bess\w*dp\b", " ", s)
    # Another concentration word left in the line («EXTRAIT … edp») is not part of the name.
    s = re.sub(r"(?i)\b(?:edp|edt|edc|edpl)\b", " ", s) if p.type else s
    s = " ".join(s.split())

    if vol_text is not None:
        value = Decimal(vol_text.replace(",", "."))
        if value != value.to_integral_value():
            p.skip = p.skip or f"дробный объём {vol_text} мл (пробник, миниатюра)"
        elif value > MAX_ML:
            p.skip = p.skip or f"объём {vol_text} больше {MAX_ML} мл"
        elif value <= 0:
            p.notes.append("нет объёма")
        else:
            p.volume = int(value)
    if p.volume is None and not p.skip:
        p.notes.append("нет объёма")
    if re.search(r"(?i)\bmin\b|\bмини", tail + " " + s) and p.volume is None:
        p.skip = p.skip or "миниатюра без объёма"

    tokens = [t for t in fold(s).split() if t]
    found = brands.find(tokens)
    raw_tokens = s.replace("&", " & ").split()
    if found:
        p.brand, used, p.brand_how = found
        if fold(p.brand) in brands.new:
            p.brand_how = "alias"
        # Drop the brand's words from the original spelling (keep its case for the name).
        rest, count = [], 0
        for tok in raw_tokens:
            folded = fold(tok)
            if count < used and folded:
                count += len(folded.split())
                continue
            rest.append(tok)
        name_tokens = rest
    else:
        # A brand the shop doesn't have: its first word is taken, to be checked by hand.
        p.brand, p.brand_how = (raw_tokens[0] if raw_tokens else None), "guess"
        name_tokens = raw_tokens[1:]
    # The brand said twice: «Jimmy Choo JIMMY CHOO FLORAL».
    if found:
        brand_words = fold(p.brand).split()
        while name_tokens and len(name_tokens) > len(brand_words):
            head = fold(" ".join(name_tokens[: len(brand_words)])).split()
            if head != brand_words:
                break
            name_tokens = name_tokens[len(brand_words) :]
    # A lone gender letter before the volume: «Armani Acqua di GIO M EdT 100».
    while name_tokens and re.fullmatch(r"[MLWUF]", name_tokens[-1], re.IGNORECASE):
        p.gender = GENDER[name_tokens[-1].lower()]
        name_tokens.pop()
    name_tokens = [t for t in name_tokens if t not in {"-", "&", "."}]
    while p.type and name_tokens and name_tokens[-1].lower() in {"parfum", "parfume", "de", "of"}:
        name_tokens.pop()
    p.name = " ".join(name_tokens).strip(" -.,")
    if fold(p.name) in {"le", "la", "les", "the", "l", "de"}:
        p.notes.append("название не прочитано: " + p.name)
    return p


# Lines looked at by hand: (brand, the name as read) -> what they are. "same": a product the
# shop has, spelled differently; "new": a product of its own though its name is close to one
# the shop has; "skip": not for the shop.
MANUAL: dict[tuple[str, str], tuple[str, str]] = {
    ("Antonio Banderas", "Blue Sediction"): ("same", "Blue Seduction MEN"),
    ("Antonio Banderas", "Blue Seduction"): ("same", "Blue Seduction MEN"),
    ("Carolina Herrera", "Chic"): ("same", "Chick"),
    ("Chanel", "No 5"): ("same", "№5"),
    ("Chanel", "N:5"): ("same", "№5"),
    ("Chanel", "No5"): ("same", "№5"),
    ("Franck Oliver", "BELLA in PARIS"): ("same", "Bella in Paris new! бел.короб"),
    ("Jo Malone", "SCARLET POPPY GOLOGNE INTENSE"): ("same", "Scarlet Poppy Intense"),
    ("Jo Malone", "TUBEROSE ANGELICA INTENSE lady"): ("same", "Tuberose Angelica Intense"),
    ("Mancera", "VILVET VANILA"): ("same", "Velvet Vanilla"),
    ("Montale", "OUD TABBACO"): ("same", "Oud Tobacco"),
    ("Montale", "SANDALSLIVER"): ("same", "Sandal Silver"),
    ("Moschino", "FANNY"): ("same", "Funny"),
    ("Shaik", "OYNX SOCHI"): ("same", "Onyx Sochi"),
    ("Versace", "Versence"): ("same", "Versense"),
    ("Hormone Paris", "THIS IS NOT OXYTOCIN PARFUME"): ("same", "This is not Oxytocin"),
    ("HFC Perfumes", "DIVIL'S INTRIGUE"): ("same", "Devils Intrigue"),
    ("Jimmy Choo", "MAN ICE"): ("same", "JMC Jimmy Choo Ice Man"),
    ("Jimmy Choo", "ILLICIT FLOWER"): ("same", "Illicit Flower"),
    ("Jimmy Choo", "JIMMY ILLICIT FLOWER"): ("same", "Illicit Flower"),
    ("Jimmy Choo", "L'eau"): ("new", "L'Eau"),
    ("Mancera", "RED TABACCO"): ("same", "RED Tobacco"),
    ("Mancera", "RED TABACO"): ("same", "RED Tobacco"),
    ("Montale", "ORIENT EXTRIME"): ("same", "Orient Extreme"),
    ("Nasomatto", "NARCOTIC V"): ("same", "Narcotic Venus"),
    ("Versace", "MAN EAU FRAICHE"): ("same", "Eau Fraiche"),
    ("Versace", "MAN EAU FRAICHE EXTRIME"): ("same", "Eau Fraiche Extreme"),
    ("Benetton", "WE ARE TRIBE COOL"): ("new", "We Are Tribe Cool"),
    ("Chanel", "Coco Mademoiselle INTENSE"): ("new", "Coco Mademoiselle Intense"),
    ("Kenzo", "L EAU POUR HOMME"): ("new", "L'Eau pour Homme"),
    ("Victoria's Secret", "Bombshell"): ("new", "Bombshell"),
    ("Yves Saint Laurent", "MYSLF INTENSE"): ("new", "MYSLF Intense"),
    ("Ormonde Perfumes", "MONTABACO INTENSIVO"): ("same", "Jayne Montabaco Intensivo UK"),
    ("Ormonde Perfumes", "MONTABACJO INTENSIVO"): ("same", "Jayne Montabaco Intensivo UK"),
    ("Kilian", "ANGEL SHARE ON THE ROCKS"): ("new", "Angels Share On The Rocks"),
    ("Kilian", "ANGEL SHARE PARADIS"): ("same", "Angels Share Paradis"),
    ("Kilian", "WOMEN IN GOLD"): ("same", "Woman in Gold"),
    ("Versace", "CRYSTAL EMIRALD"): ("new", "Crystal Emerald"),
    ("Lacoste", "Eau D Lacoste L.12.12 BLANC"): ("same", "L.12.12 Blanc"),
    ("Lanvin", "ECLAT D ARPEGE MON"): ("same", "Eclat d Aprege Mon Eclat"),
    ("Franck Oliver", "Franck Oliver"): ("same", "Oliver"),
    ("Karl Lagerfeld", "Karl Lagerfeld"): ("same", "Lagerfeld"),
    ("Dior", "Addict"): ("new", "Dior Addict"),
    ("Escentric Molecules", "02 ESCENTRIC MOLECULES"): ("skip", "название Эрика не расшифровано"),
    ("Amouage", "GUIDANCE 46"): ("new", "Guidance 46"),
    ("Hormone Paris", "THIS IS NOT DOPAMINE"): ("new", "This is not Dopamine"),
    ("Nishane", "HACIVAT Extract"): ("same", "Hacivat Extract de Parfum"),
    ("Al Haramain", "AMBER OUD TOBACCO EDITION"): ("new", "Amber Oud Tobacco Edition"),
    ("Armani", "Acqua di GIOIA"): ("new", "Acqua di Gioia"),
    ("Armani", "Stronger With YOU ABSOLUTELY"): ("new", "Stronger With You Absolutely"),
    ("Armani", "Stronger With YOU INTENSELY"): ("new", "Stronger With You Intensely"),
    ("Dior", "Homme Sport 2020"): ("new", "Dior Homme Sport 2020"),
    ("Dior", "Dior Homme Sport 2020"): ("new", "Dior Homme Sport 2020"),
    ("Initio", "OUD FOR GRACE"): ("new", "Oud For Grace"),
    ("Versace", "Pour Femme Dylan Blue"): ("new", "Pour Femme Dylan Blue"),
}
MANUAL_KEYS = {(fold(b), fold(n)): v for (b, n), v in MANUAL.items()}


# ---------- Looking in the shop ----------


@dataclass
class Shop:
    brands: Brands
    # brand name -> [(product, folded name)]
    products: dict[str, list[tuple[Product, str]]]


def load_shop(db) -> Shop:
    brand_names = list(db.scalars(select(Brand.name)))
    products: dict[str, list[tuple[Product, str]]] = defaultdict(list)
    for p in db.scalars(
        select(Product).options(joinedload(Product.brand), selectinload(Product.variants))
    ).unique():
        products[p.brand.name].append((p, fold(p.name)))
    return Shop(Brands(brand_names), products)


def similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    ta, tb = sorted(a.split()), sorted(b.split())
    return max(
        SequenceMatcher(None, a, b).ratio(),
        SequenceMatcher(None, " ".join(ta), " ".join(tb)).ratio(),
    )


def find_product(shop: Shop, p: Parsed) -> tuple[Product | None, float, str]:
    """The product the line is about: (product, score, why). Score 1.0 is the same name."""
    pool = shop.products.get(p.brand or "", [])
    key = fold(p.name)
    if not pool or not key:
        return None, 0.0, ""
    keys = [key, f"{fold(p.brand or '')} {key}"]
    keys += [f"{prefix} {key}" for prefix in PRODUCT_PREFIXES.get(p.brand or "", [])]
    scored = sorted(
        ((max(similarity(k, name) for k in keys), prod) for prod, name in pool),
        key=lambda x: -x[0],
    )
    best = scored[0][0]
    if best < 0.8:
        return None, best, ""
    tied = [prod for score, prod in scored if score >= best - 0.001]
    if p.type:
        same = [x for x in tied if (x.type or "").lower() == p.type.lower()]
        if same:
            return same[0], best, ""
        untyped = [x for x in tied if not x.type]
        if untyped and best >= SAME:
            return untyped[0], best, ""
        # The same name in another concentration is another product: not this one.
        if best >= SAME:
            return None, best, f"{tied[0].name} есть, но с типом {tied[0].type or '—'}"
        return tied[0], best, "тип отличается"
    if len(tied) == 1:
        return tied[0], best, ""
    return tied[0], best, "несколько типов: " + ", ".join(sorted({x.type or "—" for x in tied}))


def existing_variant(product: Product, volume: int | None, tester: bool):
    return next(
        (
            v
            for v in product.variants
            if v.volume_ml == volume and v.is_tester == tester and not v.is_decant and not v.option
        ),
        None,
    )


# ---------- Planning ----------


@dataclass
class Item:
    """One thing to put in the shop: a (brand, name, type, volume, tester), with the lines of
    every supplier that names it."""

    brand: str
    name: str
    type: str | None
    volume: int | None
    tester: bool
    gender: str | None
    kind: str = ""  # link | variant | new | review | skip
    why: str = ""
    product: Product | None = None
    score: float = 0.0
    lines: list[tuple[str, PriceLine]] = field(default_factory=list)  # (supplier, line)

    def cost(self) -> Decimal:
        # The higher price when a supplier names the volume twice, as a price list upload does.
        by: dict[str, Decimal] = {}
        for s, line in self.lines:
            by[s] = max(line.price, by.get(s, Decimal(0)))
        return by.get("Канат") or next(iter(by.values()))

    def barcode(self) -> str | None:
        return next((line.barcode for s, line in self.lines if s == "Эрик" and line.barcode), None)


def decide(shop: Shop, p: Parsed, supplier: str, line: PriceLine, items: dict) -> None:
    if p.skip:
        it = Item(p.brand or "", p.name, p.type, p.volume, p.tester, p.gender, "skip", p.skip)
        it.lines.append((supplier, line))
        items[("skip", supplier, line.row)] = it
        return
    if not p.name and p.brand_how != "guess":
        p.name = p.brand or ""  # a product named like its brand: «Paloma Picasso», «Tiffany & Co»
    manual = MANUAL_KEYS.get((fold(p.brand or ""), fold(p.name)))
    forced_new = False
    if manual and manual[0] == "skip":
        it = Item(p.brand or "", p.name, p.type, p.volume, p.tester, p.gender, "review", manual[1])
        it.lines.append((supplier, line))
        items[("review", supplier, line.row)] = it
        return
    if manual:
        how, target = manual
        p.name = target
        forced_new = how == "new"
    if forced_new:
        product, score, why = None, 0.0, ""
    else:
        product, score, why = find_product(shop, p)
    brand = p.brand or ""
    name, ptype = p.name, p.type
    if product is not None and not why and score >= SAME:
        brand, name, ptype = product.brand.name, product.name, product.type
    key = (fold(brand), fold(name), (ptype or "").lower(), p.volume, p.tester)
    it = items.get(key)
    if it is None:
        it = Item(brand, name, ptype, p.volume, p.tester, p.gender, product=product, score=score)
        items[key] = it
        if p.brand_how == "guess":
            it.kind, it.why = "review", "бренда нет в магазине: проверьте, как он пишется"
        elif p.volume is None:
            it.kind, it.why = "review", "не прочитан объём"
        elif not p.name:
            it.kind, it.why = "review", "не прочитано название"
        elif p.notes:
            it.kind, it.why = "review", "; ".join(p.notes)
        elif product is not None:
            if why:
                it.kind, it.why = "review", f"{why} (похоже на «{product.name}», {score:.2f})"
            elif score < SAME:
                it.kind = "review"
                it.why = f"похоже на «{product.name}» ({score:.2f}), но не то же название"
            elif existing_variant(product, p.volume, p.tester) is not None:
                it.kind = "link"
            else:
                it.kind = "variant"
        elif why:
            it.kind, it.why = "new", why
        else:
            it.kind = "new"
        if p.brand_how == "fuzzy" and it.kind in {"new", "variant", "link"}:
            it.kind, it.why = "review", f"бренд угадан по сходству: {brand}"
    it.lines.append((supplier, line))
    if p.gender and not it.gender:
        it.gender = p.gender


def run(kanat: Path | None, erik: Path | None, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    files = {"Канат": kanat, "Эрик": erik}
    items: dict = {}
    stats: dict[str, Counter] = {}
    unreadable: list[str] = []
    with SessionLocal() as db:
        shop = load_shop(db)
        for name, path in files.items():
            if path is None:
                continue
            supplier = db.scalar(select(Supplier).where(Supplier.name == name))
            if supplier is None:
                raise SystemExit(f"Нет поставщика «{name}»")
            lines, skipped = read_price_list_with_skips(
                supplier.price_format, path.read_bytes(), path.name
            )
            unreadable += [f"{name}: строка {u.row}: {u.text} → {u.value}" for u in skipped]
            matches = svc.match_lines(db, supplier, lines)
            stats[name] = Counter(
                total=len(lines),
                matched=sum(1 for m in matches if m.variant),
                ignored=sum(1 for m in matches if m.ignored),
            )
            for m in matches:
                if m.variant is not None or m.ignored:
                    continue
                parsed = parse_line(m.line.text, shop.brands, m.line.tester)
                decide(shop, parsed, name, m.line, items)
    items = merge_untyped(items)
    write(items, stats, unreadable, out)


def merge_untyped(items: dict) -> dict:
    """A new product's bottle without a type and its tester with one (or the other way round) are
    one product: the type of the other is taken, so they are not made twice."""
    types: dict[tuple, set[str]] = defaultdict(set)
    for it in items.values():
        if it.kind == "new" and it.type:
            types[(fold(it.brand), fold(it.name))].add(it.type)
    merged: dict = {}
    for key, it in items.items():
        if it.kind == "new" and not it.type:
            found = types.get((fold(it.brand), fold(it.name)), set())
            if len(found) == 1:
                it.type = next(iter(found))
        if it.kind == "skip":
            merged[key] = it
            continue
        same = (fold(it.brand), fold(it.name), (it.type or "").lower(), it.volume, it.tester)
        first = merged.setdefault(same, it)
        if first is not it:
            first.lines.extend(it.lines)
    return merged


# ---------- Output ----------


def markup_prices(cost: Decimal) -> tuple[Decimal, Decimal, Decimal]:
    return tuple(svc.price_from_cost(cost, m) for m in MARKUPS)  # type: ignore[return-value]


SMALL_WORDS = {"is", "of", "de", "du", "la", "le", "me", "up", "to", "in", "on", "at", "for", "by"}


def title(text: str) -> str:
    """ALL CAPS words in the shop's style («ROYAL AMBER» → «Royal Amber»); mixed case stays."""
    words = []
    for i, w in enumerate(text.split()):
        if re.fullmatch(r"[IVX]+", w):
            pass
        elif w.isupper() and i and w.lower() in SMALL_WORDS:
            w = w.lower()
        elif w.isupper() and len(w) > 2 and re.search(r"[A-Z]{3}", w):
            w = w.capitalize()
        words.append(w)
    return " ".join(words)


def photo_for(brand: str, name: str) -> str | None:
    folder = Path(__file__).resolve().parents[2] / "frontend" / "public" / "bottles"
    slug = re.sub(r"\s+", "-", fold(f"{brand} {name}"))
    for ext in ("jpg", "png", "webp"):
        if (folder / f"{slug}.{ext}").exists():
            return f"/bottles/{slug}.{ext}"
    return None


IMPORT_HEADER = [
    "Бренд", "Название", "Раздел", "Тип", "Пол", "Фото", "Объём, мл", "Тестер", "Штрихкод",
    "Себестоимость", "Розничная цена", "Оптовая цена", "Цена крупный опт", "Активен",
]  # fmt: skip
LINK_HEADER = [
    "Строка прайса", "Бренд", "Название", "Тип", "Объём, мл", "Вариант", "Тестер", "Не наш товар",
]  # fmt: skip


def write(items: dict, stats: dict, unreadable: list[str], out: Path) -> None:
    kinds: dict[str, list[Item]] = defaultdict(list)
    for it in items.values():
        kinds[it.kind].append(it)
    for lst in kinds.values():
        lst.sort(key=lambda i: (i.brand.lower(), i.name.lower(), i.volume or 0, i.tester))

    # The import file: new products and new volumes of known ones. A new product is hidden
    # until it has a photo; an existing product is left as it is (empty cells change nothing).
    wb = Workbook()
    ws = wb.active
    ws.title = "Импорт"
    ws.append(IMPORT_HEADER)
    to_import = [i for i in kinds["new"] + kinds["variant"]]
    to_import.sort(key=lambda i: (i.brand.lower(), i.name.lower(), i.type or "", i.volume or 0))
    for it in to_import:
        prices = markup_prices(it.cost())
        new = it.kind == "new"
        photo = photo_for(it.brand, it.name) if new else None
        ws.append(
            [
                it.brand,
                title(it.name) if new else it.name,
                "Парфюмерия" if new else None,
                it.type,
                it.gender if new else None,
                photo,
                it.volume,
                "да" if it.tester else "нет",
                None if it.tester else it.barcode(),
                int(it.cost()),
                *(int(p) for p in prices),
                ("да" if photo else "нет") if new else None,
            ]
        )
    (out / "catalog_import.xlsx").write_bytes(sheets.to_bytes(wb))

    # Links: every line of the items above and of the known volumes, per supplier.
    for supplier, file in (("Канат", "links_kanat.xlsx"), ("Эрик", "links_erik.xlsx")):
        wb = Workbook()
        ws = wb.active
        ws.title = "Сопоставление"
        ws.append(LINK_HEADER)
        n = 0
        for it in kinds["new"] + kinds["variant"] + kinds["link"]:
            shown_name = title(it.name) if it.kind == "new" else it.name
            for s, line in it.lines:
                if s != supplier:
                    continue
                if supplier == "Эрик" and line.barcode and not line.tester and it.kind != "link":
                    continue  # the barcode we import links it
                ws.append(
                    [line.text, it.brand, shown_name, it.type, it.volume, None,
                     "да" if it.tester else "нет", None]
                )  # fmt: skip
                n += 1
        if n:
            (out / file).write_bytes(sheets.to_bytes(wb))

    # Everything decided, for a look.
    wb = Workbook()
    wb.remove(wb.active)
    titles = {
        "new": "Новые товары", "variant": "Новый объём у товара", "link": "Привязать (товар есть)",
        "review": "Проверить", "skip": "Пропущено",
    }  # fmt: skip
    for kind, name in titles.items():
        ws = wb.create_sheet(name)
        ws.append(
            [
                "Поставщик",
                "Строка прайса",
                "Цена",
                "Штрихкод",
                "Бренд",
                "Название",
                "Тип",
                "Объём",
                "Тестер",
                "Пол",
                "Товар в магазине",
                "Совпадение",
                "Причина",
            ]
        )
        for it in kinds[kind]:
            for s, line in it.lines:
                ws.append(
                    [
                        s,
                        line.text,
                        int(line.price),
                        line.barcode,
                        it.brand,
                        it.name,
                        it.type,
                        it.volume,
                        "да" if it.tester else "",
                        it.gender or "",
                        (
                            f"#{it.product.id} {it.product.name} {it.product.type or ''}"
                            if it.product
                            else ""
                        ),
                        round(it.score, 2) if it.score else "",
                        it.why,
                    ]  # fmt: skip
                )
        ws.freeze_panes = "A2"
        for col, w in zip(
            "ABCDEFGHIJKLM", (9, 62, 9, 15, 20, 34, 8, 7, 7, 10, 40, 10, 50), strict=True
        ):
            ws.column_dimensions[col].width = w
    (out / "review.xlsx").write_bytes(sheets.to_bytes(wb))

    # Summary.
    lines = []
    for name, c in stats.items():
        lines.append(
            f"{name}: строк {c['total']}, уже есть {c['matched']}, «не наш товар» {c['ignored']}, "
            f"не найдено {c['total'] - c['matched'] - c['ignored']}"
        )
    products_new = {(i.brand.lower(), i.name.lower(), i.type) for i in kinds["new"]}
    lines += [
        "",
        f"Новых товаров: {len(products_new)}, объёмов в них: {len(kinds['new'])} "
        f"(тестеров {sum(i.tester for i in kinds['new'])})",
        f"Новых объёмов у существующих товаров: {len(kinds['variant'])}",
        f"Товар есть, строка не привязана: {len(kinds['link'])}",
        f"Проверить вручную: {len(kinds['review'])}",
        f"Пропущено (набор, пробник, не парфюм): {len(kinds['skip'])}",
        f"С фото из репозитория: {sum(1 for r in ws_rows(out) if r)}",
    ]
    if unreadable:
        lines += ["", "Нечитаемая цена:"] + unreadable
    both = sum(1 for i in items.values() if len({s for s, _ in i.lines}) > 1)
    lines.append(f"Есть в обоих прайсах: {both}")
    (out / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


def ws_rows(out: Path):
    from openpyxl import load_workbook

    wb = load_workbook(out / "catalog_import.xlsx", read_only=True)
    ws = wb.active
    for row in ws.iter_rows(min_row=2, values_only=True):
        yield row[5]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    ap.add_argument("--kanat", type=Path, help="Канат's price list (1С .xlsx)")
    ap.add_argument("--erik", type=Path, help="Эрик's price list (.xlsx)")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    if not (args.kanat or args.erik):
        ap.error("give at least one price list")
    run(args.kanat, args.erik, args.out)


if __name__ == "__main__":
    main()
