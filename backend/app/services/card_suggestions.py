"""A suggested card for a price list line the site has no product for: the fragrance it most
likely is (services/fragrance_source.py), its photo, and its notes, group and description in the
shop's own words (services/fragrance_text.py).

Only a suggestion: the owner sees it under the line, may pick another fragrance or paste a link,
corrects any field, and only «Создать» writes anything (services/supplier_products.create).
"""

from __future__ import annotations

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
        yield brand, name, ptype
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


def card_for(db: Session, url: str, barcode: str | None = None) -> Card:
    """The card of a fragrance the owner picked or pasted a link to."""
    return card_from(fragrance_source.facts(db, url), barcode)
