"""A fragrance database the shop's new cards are suggested from: Parfumo, with a pasted
Fragrantica link as the fallback.

Why this way:
- Parfumo's robots.txt lets robots read its fragrance pages and its sitemaps, and closes its
  search. So the shop never searches it: the sitemap (about 240 000 fragrances, the brand and
  name in each address) is copied into ``fragrance_refs`` once a week, a price list line is
  matched against it here, and only the chosen fragrance's page and photo are read.
- Fragrantica's pages answer servers with a Cloudflare challenge (403), and finding a page needs
  a search engine. Its photos are on fimgs.net under the fragrance's id, which is in the page's
  address: so the owner can paste a Fragrantica link and get its photo, and the brand and name
  in the address find the same fragrance in Parfumo's list for the notes
  (card_suggestions.card_for: only a sure match, else the likely ones to pick from).
- One request at a time with a pause between them, from the owner's press only: a list of 30
  unmatched lines is about a minute of polite reading. What a page said is kept
  (``fragrance_pages``), so the same fragrance is read once.

Facts only: the photo, the notes, the main accords, who it is for, the year, the barcodes. The
card's description is the shop's own sentence (services/fragrance_text.py).
"""

from __future__ import annotations

import difflib
import gzip
import html
import io
import logging
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import FragrancePage, FragranceRef
from app.services.importer import normalize_type

log = logging.getLogger(__name__)

USER_AGENT = "Mozilla/5.0 (compatible; Kyko/1.0)"
# The hosts a suggestion may read: the database's pages and photos, Fragrantica's photo CDN.
ALLOWED_HOSTS = {"www.parfumo.com", "parfumo.com", "media.parfumo.com", "fimgs.net"}
# Seconds between two requests to those hosts, whoever asks.
PAUSE = 1.0
TIMEOUT = 20
MAX_PAGE_BYTES = 3 * 1024 * 1024
MAX_SITEMAP_BYTES = 30 * 1024 * 1024
MAX_IMAGE_BYTES = 15 * 1024 * 1024
REFRESH_AFTER = timedelta(days=7)
PAGE_TTL = timedelta(days=30)
# A sitemap with fewer fragrances than this is broken, never a reason to empty the list.
MIN_REFS = 10_000
# Postgres advisory lock id of a refresh: one at a time, other workers wait or skip.
LOCK_ID = 731_0031

# A Fragrantica fragrance page on any of its country sites (fragrantica.com, .ru, .fr, .de, .pl,
# .com.br…; www. or m.): /<section in the site's language>/<Brand>/<Name>-<id>.html. The id is
# the same on every country site, and its photo is on fimgs.net under it.
FRAGRANTICA_HOST = re.compile(r"^(?:(?:www|m)\.)?fragrantica\.(?:[a-z]{2,6}|com?\.[a-z]{2})$")
FRAGRANTICA_PATH = re.compile(r"^/[^/]+/([^/]+)/([^/]+)-(\d+)\.html$", re.IGNORECASE)
# Parfumo's country sites spell the section in their language; the pages are the same.
PARFUMO_HOST = re.compile(r"^(?:www\.|m\.)?parfumo\.[a-z]{2,6}$")
PARFUMO_PATH = re.compile(
    r"^/(?:Perfumes|Parfums|Parfum|Profumi|Perfumy|Parfumy)/([^/]+)/([^/]+)/?$",
    re.IGNORECASE,
)
FIMGS = "https://fimgs.net/mdimg/perfume/375x500.{id}.jpg"


class SourceError(Exception):
    """The database could not be read (network, a refusal, a page that changed)."""


def base_url() -> str:
    return get_settings().fragrance_source_url.rstrip("/")


def enabled() -> bool:
    return bool(base_url())


def allowed(url: str) -> bool:
    parts = urllib.parse.urlsplit(url)
    return parts.scheme == "https" and (parts.hostname or "") in ALLOWED_HOSTS


class _AllowedRedirects(urllib.request.HTTPRedirectHandler):
    """A redirect only to another allowed https host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: PLR0913
        if not allowed(newurl):
            raise urllib.error.HTTPError(newurl, code, "redirect refused", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_AllowedRedirects)
_lock = threading.Lock()
_last = 0.0


def fetch(url: str, max_bytes: int = MAX_PAGE_BYTES) -> bytes:
    """One polite request to an allowed host (tests replace this function)."""
    global _last
    if not allowed(url):
        raise SourceError(f"Адрес не из базы ароматов: {url}")
    with _lock:
        wait = _last + PAUSE - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with _OPENER.open(req, timeout=TIMEOUT) as res:  # noqa: S310 (allowed() above)
                data = res.read(max_bytes + 1)
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise SourceError(f"{urllib.parse.urlsplit(url).hostname}: {e}") from e
        finally:
            _last = time.monotonic()
    if len(data) > max_bytes:
        raise SourceError("Ответ слишком большой")
    return data


# ---------- Matching ----------


def fold(value: str) -> str:
    """«Dolce&Gabbana» → «dolce gabbana», «Météore» → «meteore»: Latin letters and digits."""
    value = unicodedata.normalize("NFKD", value.replace("&", " "))
    value = "".join(c for c in value if not unicodedata.combining(c))
    value = value.casefold()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", value).split())


def slug_title(slug: str) -> str:
    """«Coco_Mademoiselle» / «love-delight-eau-de-parfum» → words as a title."""
    words = re.split(r"[_\-\s]+", urllib.parse.unquote(slug))
    small = {"de", "du", "la", "le", "les", "di", "of", "the", "and", "pour", "by", "et", "a"}
    out = []
    for i, w in enumerate(w for w in words if w):
        if w.isupper() or any(c.isupper() for c in w[1:]):
            out.append(w)
        elif i and w.lower() in small:
            out.append(w.lower())
        else:
            out.append(w[:1].upper() + w[1:])
    return " ".join(out)


TYPE_WORDS = {"eau", "de", "du", "parfum", "toilette", "cologne", "extrait", "edp", "edt", "edc"}
# A page about something that is not the bottle a price list sells.
NOT_A_BOTTLE = {
    "body", "mist", "hair", "deodorant", "deo", "shower", "gel", "lotion", "cream", "balm",
    "soap", "candle", "oil", "set", "coffret", "travel", "refill", "sample", "aftershave",
    "after", "shave", "splash", "stick", "bath", "scrub", "rollerball", "roll", "lip", "hand",
}  # fmt: skip
# Words a brand shares with many others: never enough to call two brands the same.
GENERIC_BRAND = {
    "parfums", "perfumes", "parfum", "perfume", "de", "paris", "the", "collection", "by",
    "maison", "les", "le", "la", "fragrances", "and", "london", "new", "york",
}  # fmt: skip


def slug_type(words: set[str]) -> str | None:
    if "toilette" in words:
        return "EDT"
    if "cologne" in words:
        return "EDC"
    if "extrait" in words:
        return "Extrait"
    if "parfum" in words:
        return "EDP" if "eau" in words else "Parfum"
    return None


@dataclass
class Candidate:
    url: str
    brand: str
    name: str
    score: float
    confidence: str = "low"  # high / medium / low


# Words many names share: they count half.
WEAK = {"pour", "homme", "femme", "for", "men", "women", "her", "him", "man", "woman", "the"}


def _alike(a: str, b: str) -> float:
    if a == b:
        return 1.0
    if a.isdigit() or b.isdigit() or max(len(a), len(b)) < 5:
        return 0.0
    # «sediction» for «seduction», «raindropps» for «raindrops», «idole» for «idol».
    return 0.8 if difflib.SequenceMatcher(None, a, b).ratio() >= 0.84 else 0.0


def _weight(word: str) -> float:
    if len(word) == 1 and not word.isdigit():
        return 0.3  # «L'eau» → «l», «Q», «K»: may be the list's gender mark
    return 0.5 if word in WEAK else 1.0


def _cover(words: list[str], others: list[str]) -> float:
    total = sum(_weight(w) for w in words)
    got = sum(_weight(w) * max((_alike(w, o) for o in others), default=0.0) for w in words)
    return got / total if total else 0.0


def score(name: str, ptype: str | None, slug: str, plain: bool = False) -> float:
    """How well a fragrance's address fits a line's name and type, from 0 to about 1.

    ``plain``: the name is a database's own name that says no concentration (a Fragrantica
    link's «Coco-Mademoiselle»): both sites call the original version by the bare name and the
    others «… Eau de Toilette», so an address that names a concentration fits a little less."""
    want = fold(name).split()
    have = fold(slug_title(slug)).split()
    core_have = [h for h in have if h not in TYPE_WORDS]
    core_want = [w for w in want if w not in TYPE_WORDS] or want
    if not core_want or not core_have:
        return 0.0
    if "".join(core_want) == "".join(core_have):
        result = 1.0  # «Torino 21» and «torino21»
    else:
        result = 0.6 * _cover(core_want, core_have) + 0.4 * _cover(core_have, core_want)
    kind = slug_type(set(have))
    if ptype and kind:
        result += 0.05 if kind == ptype else -0.12
    elif plain and kind:
        result -= 0.08
    if (set(have) & NOT_A_BOTTLE) - set(want):
        result -= 0.3
    want_numbers = {w for w in core_want if w.isdigit()}
    have_numbers = {h for h in core_have if h.isdigit() and len(h) != 4}  # 2020: a reissue year
    if want_numbers != have_numbers and (want_numbers or have_numbers):
        result -= 0.15
    return round(max(result, 0.0), 3)


_brand_keys: tuple[datetime | None, list[str]] = (None, [])


def _all_brand_keys(db: Session, loaded: datetime) -> list[str]:
    global _brand_keys
    if _brand_keys[0] != loaded:
        keys = list(db.scalars(select(FragranceRef.brand_key).distinct()))
        _brand_keys = (loaded, keys)
    return _brand_keys[1]


def brand_keys(keys: list[str], brand: str) -> dict[str, float]:
    """The database's brands that may be ours, with how sure: «Armani» → giorgio armani 0.97."""
    want = fold(brand)
    if not want:
        return {}
    words = set(want.split())
    found: dict[str, float] = {}
    for key in keys:
        if key == want:
            found[key] = 1.0
            continue
        theirs = set(key.split())
        shared = (words & theirs) - GENERIC_BRAND
        if not shared or abs(len(theirs) - len(words)) > 2:
            continue
        if words <= theirs or theirs <= words:
            found[key] = 0.97
    if not found:
        for key in difflib.get_close_matches(want, keys, n=3, cutoff=0.88):
            found[key] = 0.9  # «kurkdjan» for «kurkdjian»
    return found


def candidates(
    db: Session, brand: str, name: str, ptype: str | None, limit: int = 3, plain: bool = False
) -> list[Candidate]:
    loaded = db.scalar(select(FragranceRef.loaded_at).limit(1))
    if loaded is None:
        return []
    found = brand_keys(_all_brand_keys(db, loaded), brand)
    if not found:
        return []
    rows = db.execute(
        select(FragranceRef.brand_slug, FragranceRef.name_slug, FragranceRef.brand_key).where(
            FragranceRef.brand_key.in_(list(found))
        )
    ).all()
    base = base_url()
    scored = []
    for brand_slug, name_slug, key in rows:
        s = round(score(name, ptype, name_slug, plain) * found[key], 3)
        if s >= 0.4:
            scored.append(
                Candidate(
                    url=f"{base}/Perfumes/{brand_slug}/{name_slug}",
                    brand=slug_title(brand_slug),
                    name=slug_title(name_slug),
                    score=s,
                )
            )
    scored.sort(key=lambda c: (-c.score, len(c.name)))
    top = scored[:limit]
    for i, c in enumerate(top):
        runner = top[i + 1].score if i + 1 < len(top) else 0.0
        if i == 0 and c.score >= 0.9 and c.score - runner >= 0.05:
            c.confidence = "high"
        elif c.score >= 0.65:
            c.confidence = "medium"
    return top


# ---------- The list of fragrances ----------


def _sitemaps(index: str) -> list[str]:
    base = re.escape(base_url())
    return re.findall(rf"<loc>({base}/sitemap/sitemap_en_perfums\d+\.xml(?:\.gz)?)</loc>", index)


def parse_sitemap(xml: str) -> list[tuple[str, str]]:
    base = re.escape(base_url())
    return re.findall(rf"<loc>{base}/Perfumes/([^/<]+)/([^/<]+)</loc>", xml)


def refresh_index(db: Session) -> int:
    """Replace the list of fragrances from the sitemap (the caller commits)."""
    index = fetch(f"{base_url()}/sitemap_en.xml").decode("utf-8", "replace")
    pairs: dict[tuple[str, str], None] = {}
    for url in _sitemaps(index)[:100]:
        data = fetch(url, MAX_SITEMAP_BYTES)
        if url.endswith(".gz"):
            try:
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as gz:
                    data = gz.read(MAX_SITEMAP_BYTES * 8)
            except OSError as e:
                raise SourceError(f"Карта сайта не читается: {url}") from e
        for pair in parse_sitemap(data.decode("utf-8", "replace")):
            pairs[pair] = None
    if len(pairs) < MIN_REFS:
        raise SourceError(f"В карте сайта только {len(pairs)} ароматов: список не обновлён")
    now = datetime.now(UTC)
    rows = []
    for brand_slug, name_slug in pairs:
        b, n = urllib.parse.unquote(brand_slug), urllib.parse.unquote(name_slug)
        rows.append(
            {
                "brand_slug": brand_slug[:255],
                "name_slug": name_slug[:512],
                "brand_key": fold(slug_title(b))[:255],
                "name_key": fold(slug_title(n))[:512],
                "loaded_at": now,
            }
        )
    db.execute(delete(FragranceRef))
    for start in range(0, len(rows), 10_000):
        db.execute(insert(FragranceRef), rows[start : start + 10_000])
    log.info("fragrance list refreshed: %s fragrances", len(rows))
    return len(rows)


def index_state(db: Session) -> tuple[int, datetime | None]:
    loaded = db.scalar(select(FragranceRef.loaded_at).limit(1))
    count = db.scalar(select(func.count()).select_from(FragranceRef)) if loaded else 0
    return int(count or 0), loaded


def ensure_index(db: Session) -> bool:
    """Load the list now when there is none (the first suggestion waits about half a minute).
    Returns whether it is older than a week, so the caller refreshes it in the background."""
    loaded = db.scalar(select(FragranceRef.loaded_at).limit(1))
    if loaded is None:
        db.execute(text("SELECT pg_advisory_xact_lock(:id)"), {"id": LOCK_ID})
        if db.scalar(select(FragranceRef.loaded_at).limit(1)) is None:  # not by another worker
            refresh_index(db)
        db.commit()
        return False
    return datetime.now(UTC) - loaded > REFRESH_AFTER


def refresh_in_background() -> None:
    """A week-old list, refreshed after the response; a refresh already running is left be."""
    from app.db import SessionLocal

    with SessionLocal() as db:
        try:
            if not db.scalar(text("SELECT pg_try_advisory_xact_lock(:id)"), {"id": LOCK_ID}):
                return
            loaded = db.scalar(select(FragranceRef.loaded_at).limit(1))
            if loaded is not None and datetime.now(UTC) - loaded <= REFRESH_AFTER:
                return
            refresh_index(db)
            db.commit()
        except Exception:  # noqa: BLE001 - the old list stays; the next suggestion tries again
            db.rollback()
            log.exception("fragrance list refresh failed")


# ---------- One fragrance's page ----------


@dataclass
class Facts:
    url: str
    source: str  # parfumo / fragrantica
    brand: str
    name: str
    type: str | None = None
    gender: str | None = None  # female / male / unisex
    year: int | None = None
    image_url: str | None = None
    barcodes: list[str] = field(default_factory=list)
    top: list[str] = field(default_factory=list)
    mid: list[str] = field(default_factory=list)
    base: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)  # a page without the pyramid
    accords: list[str] = field(default_factory=list)


def _clean(fragment: str) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", fragment)).split())


def parse_page(page: str, url: str) -> Facts:
    """The facts of a Parfumo fragrance page."""
    name_m = re.search(r'class="p_name_h1"[^>]*>(.*?)<span itemprop="brand"', page, re.S)
    brand_m = re.search(
        r'class="p_brand_name[^"]*">\s*<a [^>]*>\s*<span itemprop="name">(.*?)</span>', page, re.S
    )
    if not name_m or not brand_m:
        raise SourceError("Страница аромата не похожа на страницу аромата")
    facts = Facts(url=url, source="parfumo", brand=_clean(brand_m.group(1)), name="")
    facts.name = _clean(name_m.group(1))
    if m := re.search(r"/Release_Years/(\d{4})", page):
        facts.year = int(m.group(1))
    if m := re.search(r'<span class="p_con[^"]*">(.*?)<', page, re.S):
        facts.type = normalize_type(_clean(m.group(1)))
    if m := re.search(r'class="p_gender_big[^"]*"><i class="fa fa-([a-z-]+)"', page):
        facts.gender = {"venus": "female", "mars": "male", "venus-mars": "unisex"}.get(m.group(1))
    if m := re.search(r'<img src="([^"]+)"[^>]*class="p-main-img"', page):
        src = html.unescape(m.group(1))
        facts.image_url = src.split("?")[0] + "?width=1200&aspect_ratio=1:1"
    facts.barcodes = re.findall(r'itemprop="gtin1[234]" content="(\d{8,14})"', page)
    seen: set[tuple[str, str]] = set()
    for level, note in re.findall(
        r'data-nt="([tmbn])"[^>]*><span[^>]*><img[^>]*?alt="([^"]*)"', page
    ):
        note = html.unescape(note).strip()
        if not note or (level, note) in seen:
            continue
        seen.add((level, note))
        {"t": facts.top, "m": facts.mid, "b": facts.base, "n": facts.notes}[level].append(note)
    start = page.find("Main accords")
    if start >= 0:
        end = page.find("<h2", start + 20)
        block = page[start : end if end > 0 else start + 6000]
        facts.accords = [_clean(a) for a in re.findall(r'class="text-xs grey">([^<]+)<', block)]
    return facts


def clean_link(text: str) -> str:
    """The address in what the owner pasted: «Посмотри https://…html?utm=1 )» or a bare
    «fragrantica.ru/perfume/…» → the https address, without the query and the anchor."""
    text = (text or "").strip()
    m = re.search(r"https?://\S+", text, re.IGNORECASE)
    if m:
        found = m.group(0)
        lone = found == text
    else:
        m = re.search(r"(?:[\w-]+\.)*(?:fragrantica|parfumo)\.[^\s/]+/\S*", text, re.IGNORECASE)
        if not m:
            return text
        lone = m.group(0) == text
        found = "https://" + m.group(0)
    parts = urllib.parse.urlsplit(found)
    path = parts.path
    # After the address: «,» «»» «…» never end a name. Out of a sentence «.» «!» «?» are the
    # sentence's too, and so is a «)» that closes no «(» of the address («…/Name_(2019)» keeps it).
    tail = ',;»">]…' if lone else ".,;:!?»\"'>]…"
    while (path and path[-1] in tail) or (
        not lone and path.endswith(")") and path.count(")") > path.count("(")
    ):
        path = path[:-1]
    if path.lower().endswith(".html/"):
        path = path[:-1]
    host = (parts.hostname or "").lower()
    return urllib.parse.urlunsplit(("https", host, path, "", ""))


def is_fragrantica(url: str) -> bool:
    return bool(FRAGRANTICA_HOST.match(urllib.parse.urlsplit(url).hostname or ""))


def fragrantica_facts(url: str) -> Facts | None:
    """A Fragrantica link: its pages are closed to servers, so only the photo (by the id in the
    address) and the brand and name the address spells. None for another site's address."""
    if not is_fragrantica(url):
        return None
    m = FRAGRANTICA_PATH.match(urllib.parse.urlsplit(url).path)
    if not m:
        raise SourceError(
            "Это ссылка Fragrantica, но не на страницу аромата: откройте сам аромат "
            "и скопируйте адрес страницы (он кончается номером и .html)"
        )
    brand, name, ident = m.groups()
    return Facts(
        url=url,
        source="fragrantica",
        brand=slug_title(brand),
        name=slug_title(name),
        image_url=FIMGS.format(id=ident),
    )


def parfumo_page(url: str) -> str:
    """A Parfumo page on any of its country sites as the configured database's address."""
    parts = urllib.parse.urlsplit(url)
    if not PARFUMO_HOST.match(parts.hostname or ""):
        return url
    m = PARFUMO_PATH.match(parts.path)
    base = base_url()
    if not m or "parfumo." not in base:
        return url
    return f"{base}/Perfumes/{m.group(1)}/{m.group(2)}"


def is_source_page(url: str) -> bool:
    base = base_url()
    return bool(base) and re.match(rf"{re.escape(base)}/Perfumes/[^/]+/[^/?#]+$", url) is not None


def facts(db: Session, url: str) -> Facts:
    """What the page says, read once a month at most."""
    url = clean_link(url)
    if found := fragrantica_facts(url):
        return found
    url = parfumo_page(url)
    if not is_source_page(url):
        raise SourceError("Нужна ссылка на страницу аромата Parfumo или Fragrantica")
    kept = db.get(FragrancePage, url)
    if kept is not None and datetime.now(UTC) - kept.fetched_at <= PAGE_TTL:
        return Facts(**kept.data)
    page = fetch(url).decode("utf-8", "replace")
    result = parse_page(page, url)
    data = asdict(result)
    if kept is None:
        db.add(FragrancePage(url=url, data=data))
    else:
        kept.data = data
        kept.fetched_at = datetime.now(UTC)
    db.flush()
    return result


def download_image(url: str) -> bytes:
    if not allowed(url):
        raise SourceError("Фото не из базы ароматов")
    return fetch(url, MAX_IMAGE_BYTES)
