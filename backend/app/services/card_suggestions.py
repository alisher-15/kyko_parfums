"""A suggested card for a price list line the site has no product for: the fragrance it most
likely is (services/fragrance_source.py), its photo, and its notes, group and description in the
shop's own words (services/fragrance_text.py).

Only a suggestion: the owner sees it under the line, may pick another fragrance or paste a link,
corrects any field, and only «Создать» writes anything (services/supplier_products.create).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from app.services import barcodes, fragrance_source, fragrance_text
from app.services.fragrance_source import Candidate, Facts
from app.services.supplier_products import _brands, parse_line

# How price lists write brands that the fragrance database spells out.
BRAND_ALIASES = {
    "ysl": "Yves Saint Laurent",
    "c herrera": "Carolina Herrera",
    "ch": "Carolina Herrera",
    "jmc": "Jimmy Choo",
    "d g": "Dolce Gabbana",
    "mfk": "Maison Francis Kurkdjian",
    "francis kurkdjan": "Maison Francis Kurkdjian",
    "a banderos": "Antonio Banderas",
    "victoria secret": "Victoria's Secret",
    "tiffany co": "Tiffany",
    "killan": "Kilian",
    "by kilian": "Kilian",
    "xerjof": "Xerjoff",
    "orta parisi": "Orto Parisi",
    "franck oliver": "Franck Olivier",
    "clive cristian": "Clive Christian",
}


@dataclass
class Card:
    """What the chosen fragrance gives the card, ready for the form."""

    url: str
    source: str
    brand: str
    name: str
    type: str | None
    gender: str | None
    year: int | None
    image_url: str | None
    top_notes: str
    mid_notes: str
    base_notes: str
    group: str | None
    description: str
    accords: list[str] = field(default_factory=list)
    # The line's barcode is on the fragrance's page: it is this fragrance for sure.
    barcode_match: bool = False
    # A Fragrantica link (its page is closed to servers): the Parfumo page its notes, group,
    # type and description come from, found by the brand and name in the link, and why there
    # are none; the likely Parfumo fragrances when the match is not sure (the owner picks one).
    facts_url: str | None = None
    facts_name: str | None = None
    facts_note: str | None = None
    matches: list[Candidate] = field(default_factory=list)


@dataclass
class Suggestion:
    enabled: bool
    candidates: list[Candidate] = field(default_factory=list)
    card: Card | None = None
    error: str | None = None
    # The list of fragrances is a week old: it is refreshed after this answer.
    stale: bool = False


def card_from(facts: Facts, barcode: str | None = None) -> Card:
    top = fragrance_text.notes_ru(facts.top)
    mid = fragrance_text.notes_ru(facts.mid)
    base = fragrance_text.notes_ru(facts.base)
    flat = fragrance_text.notes_ru(facts.notes)
    name = facts.name
    code = barcodes.normalize(barcode) if barcode else None
    return Card(
        url=facts.url,
        source=facts.source,
        brand=facts.brand,
        name=name,
        type=facts.type,
        gender=facts.gender,
        year=facts.year,
        image_url=facts.image_url,
        # A page without the pyramid lists its notes once: they are said in the description
        # only, since none of the three fields fits them.
        top_notes=", ".join(top),
        mid_notes=", ".join(mid),
        base_notes=", ".join(base),
        group=fragrance_text.group_for(facts.accords),
        description=fragrance_text.describe(
            brand=facts.brand,
            name=name,
            gender=facts.gender,
            year=facts.year,
            accords=facts.accords,
            top=top,
            mid=mid,
            base=base,
            notes=flat,
        )
        if facts.source == "parfumo"
        else "",
        accords=[fragrance_text.accord_ru(a) for a in facts.accords],
        barcode_match=bool(code and any(barcodes.normalize(b) == code for b in facts.barcodes)),
    )


def _guesses(db: Session, line: str, brand: str | None, name: str | None, ptype: str | None):
    """(brand, name, type) to look for: the form's own when given, else the line read with the
    site's brands, then the line's first words as the brand (a brand the site doesn't have yet)."""
    if brand and name:
        yield _brand_for_search(brand), name, ptype
        return
    parsed = parse_line(line, _brands(db))
    ptype = ptype or parsed.type
    alias = BRAND_ALIASES.get(fragrance_source.fold(parsed.brand))
    yield alias or parsed.brand, parsed.name, ptype
    if parsed.brand_id is not None:
        return
    words = f"{parsed.brand} {parsed.name}".split()
    for n in (2, 3, 1):
        if len(words) > n:
            head = " ".join(words[:n])
            yield BRAND_ALIASES.get(fragrance_source.fold(head), head), " ".join(words[n:]), ptype


def suggest(
    db: Session,
    line: str,
    barcode: str | None = None,
    brand: str | None = None,
    name: str | None = None,
    ptype: str | None = None,
) -> Suggestion:
    """The fragrances the line may be, and the card of the likeliest one (read from its page)."""
    if not fragrance_source.enabled():
        return Suggestion(enabled=False)
    result = Suggestion(enabled=True)
    try:
        result.stale = fragrance_source.ensure_index(db)
    except fragrance_source.SourceError as e:
        return Suggestion(enabled=True, error=f"Список ароматов не загрузился: {e}")
    best: list[Candidate] = []
    for b, n, t in _guesses(db, line, brand, name, ptype):
        n = n or b  # «Paloma Picasso EdP 50»: the brand is the name
        if not b:
            continue
        found = fragrance_source.candidates(db, b, n, t)
        if found and (not best or found[0].score > best[0].score):
            best = found
        if best and best[0].confidence == "high":
            break
    result.candidates = best
    if best:
        try:
            facts = fragrance_source.facts(db, best[0].url)
            result.card = card_from(facts, barcode)
            if result.card.barcode_match:
                best[0].confidence = "high"
        except fragrance_source.SourceError as e:
            result.error = f"Страница аромата не прочиталась: {e}"
    return result


# «Coco Mademoiselle Eau De Toilette» (a Fragrantica address's name) → «Coco Mademoiselle».
# A bare «Parfum» stays: «Le Parfum», «Parfum de Peau» are names.
CONCENTRATION_TAIL = re.compile(
    r"\s+(?:eau\s+de\s+(?:toilette|parfum|cologne)|extrait\s+de\s+parfum)$", re.I
)


def _brand_for_search(brand: str) -> str:
    return BRAND_ALIASES.get(fragrance_source.fold(brand), brand)


def _take_facts(card: Card, facts: Facts, barcode: str | None) -> None:
    """A Fragrantica card gets the Parfumo page's facts; its own link and photo stay."""
    other = card_from(facts, barcode)
    card.brand, card.name = other.brand, other.name
    card.type, card.gender, card.year = other.type, other.gender, other.year
    card.top_notes, card.mid_notes, card.base_notes = (
        other.top_notes,
        other.mid_notes,
        other.base_notes,
    )
    card.group, card.description, card.accords = other.group, other.description, other.accords
    card.barcode_match = other.barcode_match
    card.image_url = card.image_url or other.image_url
    card.facts_url = facts.url
    card.facts_name = f"{facts.brand} {facts.name}"
    card.facts_note = None
    card.matches = []


def _with_parfumo(
    db: Session, card: Card, link: Facts, barcode: str | None, facts_url: str | None
) -> None:
    """The notes of a Fragrantica fragrance from the same fragrance on Parfumo: the page the
    owner picked (``facts_url``), else the list's match when it is sure. A doubtful match is
    never taken: the likely ones are offered instead, so a wrong pyramid never fills a card."""
    if facts_url:
        page = fragrance_source.parfumo_page(fragrance_source.clean_link(facts_url))
        if not fragrance_source.is_source_page(page):
            raise fragrance_source.SourceError("Ноты берутся только со страницы аромата Parfumo")
        _take_facts(card, fragrance_source.facts(db, page), barcode)
        return
    # The link's name says its concentration («…-Eau-de-Toilette») or none (the original):
    # with no Parfumo match the card still gets the type, and a name without it.
    kind = fragrance_source.slug_type(set(fragrance_source.fold(link.name).split()))
    if kind and not card.type:
        card.type = kind
        plain = CONCENTRATION_TAIL.sub("", card.name).strip()
        card.name = plain or card.name
    try:
        fragrance_source.ensure_index(db)
    except fragrance_source.SourceError as e:
        card.facts_note = f"Список ароматов Parfumo не загрузился, ноты не подобраны: {e}"
        return
    found = fragrance_source.candidates(
        db, _brand_for_search(link.brand), link.name, kind, plain=kind is None
    )
    if found and found[0].confidence == "high":
        try:
            _take_facts(card, fragrance_source.facts(db, found[0].url), barcode)
            return
        except fragrance_source.SourceError as e:
            card.facts_note = f"Страница аромата на Parfumo не прочиталась: {e}"
            card.matches = found
            return
    card.matches = found
    card.facts_note = (
        "На Parfumo этот аромат не нашёлся уверенно: выберите его ниже, чтобы взять ноты"
        if found
        else "На Parfumo такого аромата не нашлось: ноты и описание впишите сами "
        "или вставьте ссылку на него с Parfumo"
    )


def card_for(
    db: Session, url: str, barcode: str | None = None, facts_url: str | None = None
) -> Card:
    """The card of a fragrance the owner picked or pasted a link to. A Fragrantica link gives
    its photo, and the notes of the same fragrance on Parfumo (``_with_parfumo``)."""
    facts = fragrance_source.facts(db, url)
    card = card_from(facts, barcode)
    if facts.source == "fragrantica":
        _with_parfumo(db, card, facts, barcode, facts_url)
    return card
