"""Our own words for a fragrance's facts: notes and accords in Russian, the olfactory group, and a
short description made from them by a template.

Nothing here copies another site's text: a fragrance database gives facts (the notes, the main
accords, who it is for, the year), and the card says them in the shop's own sentence. A note the
dictionary doesn't know stays as the source wrote it (in English), so the owner sees it and can
correct it.
"""

from __future__ import annotations

import re
import unicodedata

# English note → Russian, lower case. Qualified notes («Calabrian bergamot», «Bulgarian rose»)
# fall back to the longest known ending («bergamot», «rose»).
NOTES: dict[str, str] = {
    # Citrus
    "bergamot": "бергамот",
    "lemon": "лимон",
    "lime": "лайм",
    "orange": "апельсин",
    "bitter orange": "горький апельсин",
    "blood orange": "красный апельсин",
    "sweet orange": "сладкий апельсин",
    "mandarin": "мандарин",
    "mandarin orange": "мандарин",
    "tangerine": "мандарин",
    "clementine": "клементин",
    "grapefruit": "грейпфрут",
    "pink grapefruit": "розовый грейпфрут",
    "yuzu": "юдзу",
    "neroli": "нероли",
    "petitgrain": "петитгрейн",
    "orange blossom": "цветок апельсина",
    "citron": "цитрон",
    "citrus": "цитрусы",
    "citruses": "цитрусы",
    "citrus notes": "цитрусы",
    "kumquat": "кумкват",
    "pomelo": "помело",
    "lemongrass": "лемонграсс",
    "verbena": "вербена",
    "lemon verbena": "лимонная вербена",
    # Fruits
    "apple": "яблоко",
    "green apple": "зелёное яблоко",
    "pear": "груша",
    "peach": "персик",
    "apricot": "абрикос",
    "plum": "слива",
    "cherry": "вишня",
    "black cherry": "чёрная вишня",
    "raspberry": "малина",
    "strawberry": "клубника",
    "blackberry": "ежевика",
    "blueberry": "черника",
    "blackcurrant": "чёрная смородина",
    "black currant": "чёрная смородина",
    "cassis": "чёрная смородина",
    "red berries": "красные ягоды",
    "berries": "ягоды",
    "pineapple": "ананас",
    "mango": "манго",
    "coconut": "кокос",
    "banana": "банан",
    "melon": "дыня",
    "watermelon": "арбуз",
    "fig": "инжир",
    "fig leaf": "лист инжира",
    "lychee": "личи",
    "litchi": "личи",
    "passion fruit": "маракуйя",
    "passionfruit": "маракуйя",
    "pomegranate": "гранат",
    "quince": "айва",
    "grape": "виноград",
    "date": "финик",
    "dates": "финики",
    "rhubarb": "ревень",
    "guava": "гуава",
    "papaya": "папайя",
    "kiwi": "киви",
    "nectarine": "нектарин",
    "fruits": "фрукты",
    "fruity notes": "фруктовые ноты",
    "red apple": "красное яблоко",
    "candied fruits": "цукаты",
    # Flowers
    "rose": "роза",
    "damask rose": "дамасская роза",
    "turkish rose": "турецкая роза",
    "bulgarian rose": "болгарская роза",
    "may rose": "майская роза",
    "centifolia rose": "роза сентифолия",
    "rose de mai": "майская роза",
    "jasmine": "жасмин",
    "jasmine sambac": "жасмин самбак",
    "sambac jasmine": "жасмин самбак",
    "tuberose": "тубероза",
    "ylang-ylang": "иланг-иланг",
    "ylang ylang": "иланг-иланг",
    "iris": "ирис",
    "orris": "ирис",
    "orris root": "корень ириса",
    "violet": "фиалка",
    "violet leaf": "лист фиалки",
    "lily": "лилия",
    "lily of the valley": "ландыш",
    "muguet": "ландыш",
    "peony": "пион",
    "magnolia": "магнолия",
    "gardenia": "гардения",
    "freesia": "фрезия",
    "orchid": "орхидея",
    "black orchid": "чёрная орхидея",
    "lotus": "лотос",
    "water lily": "кувшинка",
    "heliotrope": "гелиотроп",
    "mimosa": "мимоза",
    "osmanthus": "османтус",
    "geranium": "герань",
    "lavender": "лаванда",
    "lavandin": "лавандин",
    "carnation": "гвоздика (цветок)",
    "honeysuckle": "жимолость",
    "hyacinth": "гиацинт",
    "narcissus": "нарцисс",
    "daffodil": "нарцисс",
    "lilac": "сирень",
    "cherry blossom": "цветок вишни",
    "sakura": "сакура",
    "frangipani": "франжипани",
    "plumeria": "плюмерия",
    "tiare flower": "цветок тиаре",
    "tiare": "тиаре",
    "champaca": "чампака",
    "neroli oil": "нероли",
    "white flowers": "белые цветы",
    "floral notes": "цветочные ноты",
    "flowers": "цветы",
    "chamomile": "ромашка",
    "camellia": "камелия",
    "acacia": "акация",
    "linden": "липа",
    "linden blossom": "цветок липы",
    "hibiscus": "гибискус",
    "marigold": "бархатцы",
    "immortelle": "бессмертник",
    "orange flower": "цветок апельсина",
    "apple blossom": "цветок яблони",
    "peach blossom": "цветок персика",
    "rosehip": "шиповник",
    "wisteria": "глициния",
    "gardenia flower": "гардения",
    "mimosa flower": "мимоза",
    # Spices and herbs
    "pink pepper": "розовый перец",
    "black pepper": "чёрный перец",
    "pepper": "перец",
    "sichuan pepper": "сычуаньский перец",
    "cardamom": "кардамон",
    "cinnamon": "корица",
    "clove": "гвоздика",
    "cloves": "гвоздика",
    "nutmeg": "мускатный орех",
    "ginger": "имбирь",
    "saffron": "шафран",
    "star anise": "бадьян",
    "anise": "анис",
    "cumin": "тмин",
    "coriander": "кориандр",
    "caraway": "тмин",
    "chili pepper": "перец чили",
    "spices": "специи",
    "spicy notes": "пряные ноты",
    "basil": "базилик",
    "mint": "мята",
    "peppermint": "перечная мята",
    "spearmint": "мята",
    "rosemary": "розмарин",
    "sage": "шалфей",
    "clary sage": "мускатный шалфей",
    "thyme": "тимьян",
    "artemisia": "полынь",
    "wormwood": "полынь",
    "absinthe": "абсент",
    "tarragon": "эстрагон",
    "bay leaf": "лавровый лист",
    "juniper": "можжевельник",
    "juniper berries": "ягоды можжевельника",
    "elemi": "элеми",
    "galbanum": "гальбанум",
    "fennel": "фенхель",
    "angelica": "дягиль",
    "mate": "мате",
    "tea": "чай",
    "green tea": "зелёный чай",
    "black tea": "чёрный чай",
    "white tea": "белый чай",
    "earl grey tea": "чай эрл грей",
    "herbs": "травы",
    "aromatic notes": "ароматические ноты",
    "green notes": "зелёные ноты",
    "grass": "трава",
    "cut grass": "скошенная трава",
    "bamboo": "бамбук",
    "ivy": "плющ",
    "blackcurrant leaf": "лист чёрной смородины",
    "tomato leaf": "лист томата",
    # Woods
    "sandalwood": "сандал",
    "cedar": "кедр",
    "cedarwood": "кедр",
    "virginia cedar": "виргинский кедр",
    "atlas cedar": "атласский кедр",
    "vetiver": "ветивер",
    "patchouli": "пачули",
    "oud": "уд",
    "agarwood": "уд",
    "agarwood (oud)": "уд",
    "guaiac wood": "гваяковое дерево",
    "guaiacwood": "гваяковое дерево",
    "birch": "берёза",
    "birch tar": "берёзовый дёготь",
    "cypress": "кипарис",
    "pine": "сосна",
    "fir": "пихта",
    "fir balsam": "пихтовый бальзам",
    "oakmoss": "дубовый мох",
    "oak moss": "дубовый мох",
    "moss": "мох",
    "cashmeran": "кашемировое дерево",
    "cashmere wood": "кашемировое дерево",
    "cashmere": "кашемир",
    "ebony": "эбеновое дерево",
    "rosewood": "розовое дерево",
    "teak": "тик",
    "oak": "дуб",
    "mahogany": "красное дерево",
    "driftwood": "дрейфующее дерево",
    "woods": "древесина",
    "woody notes": "древесные ноты",
    "cedar leaf": "лист кедра",
    "papyrus": "папирус",
    "cypriol": "сиприол",
    "nagarmotha": "нагармота",
    "palo santo": "пало санто",
    "hinoki": "хиноки",
    "akigalawood": "акигалавуд",
    "iso e super": "iso e super",
    "ambroxan": "амброксан",
    "ambrox": "амброксан",
    "cetalox": "цеталокс",
    # Resins and balsams
    "amber": "амбра",
    "ambergris": "серая амбра",
    "ambrette": "амбретта",
    "ambrette seed": "семена амбретты",
    "labdanum": "ладанник",
    "incense": "ладан",
    "frankincense": "ладан",
    "olibanum": "ладан",
    "myrrh": "мирра",
    "benzoin": "бензоин",
    "tolu balsam": "толуанский бальзам",
    "peru balsam": "перуанский бальзам",
    "styrax": "стиракс",
    "opoponax": "опопонакс",
    "copal": "копал",
    "resins": "смолы",
    "balsamic notes": "бальзамические ноты",
    # Musks and animal notes
    "musk": "мускус",
    "white musk": "белый мускус",
    "musks": "мускусы",
    "leather": "кожа",
    "suede": "замша",
    "castoreum": "кастореум",
    "civet": "цибетин",
    "animalic notes": "анималистичные ноты",
    "ambery notes": "амбровые ноты",
    # Sweet and gourmand
    "vanilla": "ваниль",
    "bourbon vanilla": "бурбонская ваниль",
    "madagascar vanilla": "мадагаскарская ваниль",
    "vanilla absolute": "абсолют ванили",
    "tonka bean": "бобы тонка",
    "tonka": "бобы тонка",
    "caramel": "карамель",
    "honey": "мёд",
    "chocolate": "шоколад",
    "dark chocolate": "тёмный шоколад",
    "cocoa": "какао",
    "coffee": "кофе",
    "praline": "пралине",
    "almond": "миндаль",
    "bitter almond": "горький миндаль",
    "hazelnut": "фундук",
    "pistachio": "фисташка",
    "chestnut": "каштан",
    "sugar": "сахар",
    "brown sugar": "коричневый сахар",
    "cotton candy": "сахарная вата",
    "marshmallow": "маршмеллоу",
    "milk": "молоко",
    "cream": "сливки",
    "whipped cream": "взбитые сливки",
    "butter": "масло",
    "rum": "ром",
    "cognac": "коньяк",
    "whiskey": "виски",
    "whisky": "виски",
    "champagne": "шампанское",
    "wine": "вино",
    "gin": "джин",
    "tobacco": "табак",
    "tobacco leaf": "табачный лист",
    "licorice": "лакрица",
    "liquorice": "лакрица",
    "gourmand notes": "гурманские ноты",
    "sweet notes": "сладкие ноты",
    "biscuit": "печенье",
    "bread": "хлеб",
    "rice": "рис",
    "popcorn": "попкорн",
    "toffee": "ирис (конфета)",
    "maple syrup": "кленовый сироп",
    "coumarin": "кумарин",
    # Fresh, aquatic and other
    "sea notes": "морские ноты",
    "marine notes": "морские ноты",
    "aquatic notes": "водные ноты",
    "water notes": "водные ноты",
    "sea salt": "морская соль",
    "salt": "соль",
    "seaweed": "водоросли",
    "algae": "водоросли",
    "ozonic notes": "озоновые ноты",
    "ozone": "озон",
    "calone": "калон",
    "aldehydes": "альдегиды",
    "powdery notes": "пудровые ноты",
    "powder": "пудра",
    "earthy notes": "землистые ноты",
    "smoke": "дым",
    "smoky notes": "дымные ноты",
    "metallic notes": "металлические ноты",
    "mineral notes": "минеральные ноты",
    "rain": "дождь",
    "air": "воздух",
    "hedione": "гедион",
    "violet leaves": "листья фиалки",
    "leaves": "листья",
    "green leaves": "зелёные листья",
    "orris butter": "масло ириса",
}

# Main accord (as the source names it) → (first part of a compound adjective, the adjective).
ACCORDS: dict[str, tuple[str, str]] = {
    "floral": ("цветочно", "цветочный"),
    "sweet": ("сладко", "сладкий"),
    "fresh": ("свеже", "свежий"),
    "fruity": ("фруктово", "фруктовый"),
    "woody": ("древесно", "древесный"),
    "spicy": ("пряно", "пряный"),
    "citrus": ("цитрусово", "цитрусовый"),
    "citrusy": ("цитрусово", "цитрусовый"),
    "oriental": ("восточно", "восточный"),
    "resinous": ("смолисто", "смолистый"),
    "smoky": ("дымно", "дымный"),
    "powdery": ("пудрово", "пудровый"),
    "creamy": ("сливочно", "сливочный"),
    "aquatic": ("водно", "водный"),
    "green": ("зелёно", "зелёный"),
    "leathery": ("кожано", "кожаный"),
    "leather": ("кожано", "кожаный"),
    "gourmand": ("гурманско", "гурманский"),
    "animal": ("анималистично", "анималистичный"),
    "animalic": ("анималистично", "анималистичный"),
    "earthy": ("землисто", "землистый"),
    "aromatic": ("травяно", "травяной"),
    "chypre": ("шипрово", "шипровый"),
    "fougere": ("фужерно", "фужерный"),
    "balsamic": ("бальзамично", "бальзамический"),
    "musky": ("мускусно", "мускусный"),
    "amber": ("амброво", "амбровый"),
    "ambery": ("амброво", "амбровый"),
    "vanilla": ("ванильно", "ванильный"),
    "warm spicy": ("пряно", "пряный"),
    "fresh spicy": ("свеже-пряно", "свеже-пряный"),
    "synthetic": ("синтетически", "синтетический"),
}

# The shop's olfactory groups (Product.category), by the first accord that names one.
GROUPS: dict[str, str] = {
    "floral": "Цветочные",
    "woody": "Древесные",
    "oriental": "Восточные",
    "resinous": "Восточные",
    "amber": "Восточные",
    "ambery": "Восточные",
    "balsamic": "Восточные",
    "spicy": "Пряные",
    "warm spicy": "Пряные",
    "citrus": "Цитрусовые",
    "citrusy": "Цитрусовые",
    "aquatic": "Акватические",
    "fruity": "Фруктовые",
    "gourmand": "Гурманские",
    "sweet": "Гурманские",
    "vanilla": "Гурманские",
    "chypre": "Шипровые",
    "fougere": "Фужерные",
    "aromatic": "Фужерные",
    "leathery": "Кожаные",
    "leather": "Кожаные",
}

GENDER_WORD = {"female": "женский", "male": "мужской", "unisex": "унисекс"}


def _key(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9 \-()]+", " ", text.casefold()).split())


def note_ru(note: str) -> str:
    """«Calabrian bergamot» → «бергамот»; a note not in the dictionary stays as it was."""
    key = _key(note)
    if key in NOTES:
        return NOTES[key]
    words = key.split()
    for start in range(1, len(words)):
        tail = " ".join(words[start:])
        if tail in NOTES:
            return NOTES[tail]
    return note.strip()


def notes_ru(notes: list[str]) -> list[str]:
    """Translated, in order, without repeats (two kinds of rose are one «роза»)."""
    out: list[str] = []
    for n in notes:
        ru = note_ru(n)
        if ru and ru.casefold() not in (x.casefold() for x in out):
            out.append(ru)
    return out


def accord_ru(accord: str) -> str:
    known = ACCORDS.get(_key(accord))
    return known[1] if known else accord.strip()


def group_for(accords: list[str]) -> str | None:
    for a in accords:
        if (g := GROUPS.get(_key(a))) is not None:
            return g
    return None


def _character(accords: list[str]) -> str:
    """The first two known accords as one adjective: «цветочно-сладкий»."""
    known = [ACCORDS[k] for a in accords if (k := _key(a)) in ACCORDS]
    if not known:
        return ""
    if len(known) == 1 or known[0] == known[1]:
        return known[0][1]
    return f"{known[0][0]}-{known[1][1]}"


def _join(items: list[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " и " + items[-1]


def describe(
    *,
    brand: str,
    name: str,
    gender: str | None,
    year: int | None,
    accords: list[str],
    top: list[str],
    mid: list[str],
    base: list[str],
    notes: list[str],
) -> str:
    """Two sentences of the shop's own: who it is for and its character, then the notes.

    «Coco Mademoiselle от Chanel — женский цветочно-сладкий аромат 2001 года. В верхних нотах
    апельсин, мандарин и бергамот, в сердце жасмин и роза, в базе пачули, ветивер и ваниль.»
    """
    words = [w for w in (GENDER_WORD.get(gender or ""), _character(accords)) if w]
    if gender == "unisex" and len(words) == 2:
        # «унисекс» is not declined: «древесно-пряный аромат унисекс».
        head = f"{words[1]} аромат унисекс"
    else:
        head = " ".join([*words, "аромат"])
    first = f"{name} от {brand} — {head}" + (f" {year} года" if year else "") + "."
    parts = []
    if top or mid or base:
        for label, items in (("в верхних нотах", top), ("в сердце", mid), ("в базе", base)):
            if items:
                parts.append(f"{label} {_join(items[:3])}")
        second = ", ".join(parts)
        second = second[:1].upper() + second[1:] + "."
    elif notes:
        second = f"Ноты: {_join(notes[:5])}."
    else:
        second = ""
    return f"{first} {second}".strip()
