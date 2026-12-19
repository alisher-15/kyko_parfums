import logging
import uuid
from dataclasses import asdict
from zipfile import BadZipFile

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from openpyxl.utils.exceptions import InvalidFileException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.db import get_db
from app.deps import require_admin
from app.models import (
    DocumentStatus,
    Gender,
    ProductVariant,
    StockReceipt,
    Supplier,
    SupplierLink,
    SupplierPrice,
    SupplierPriceList,
    User,
)
from app.schemas.admin import UploadOut
from app.schemas.suppliers import (
    CardDraftIn,
    CardDraftOut,
    CardPhotoIn,
    CardSourceIn,
    CardSuggestIn,
    CardSuggestionOut,
    FragranceCandidateOut,
    IgnoredLineOut,
    LinkIn,
    LinkOut,
    LinkProblem,
    LinksReport,
    NewCardIn,
    NewCardOut,
    PriceChangeLine,
    PriceListOut,
    PriceListReport,
    SimilarProductOut,
    SimilarVariantOut,
    SuggestedCardOut,
    SupplierIn,
    SupplierOut,
    SupplierUpdate,
    SuspiciousLine,
    UnmatchedLine,
    UnreadableLine,
    VariantSupplierPrice,
)
from app.services import (
    card_suggestions,
    decant_composite,
    fragrance_source,
    images,
    importer,
    storage,
    supplier_products,
)
from app.services import suppliers as svc
from app.services.price_lists import (
    PriceListError,
    Unreadable,
    line_key,
    read_price_list_with_skips,
)

router = APIRouter()
log = logging.getLogger(__name__)

CHANGES_LIMIT = 300
MAX_FILE = 50 * 1024 * 1024
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _supplier(db: Session, supplier_id: int) -> Supplier:
    supplier = db.get(Supplier, supplier_id)
    if supplier is None:
        raise HTTPException(404, "Поставщик не найден")
    return supplier


async def _read(file: UploadFile) -> tuple[bytes, str]:
    name = file.filename or ""
    if not name.lower().endswith((".xlsx", ".xlsm", ".csv")):
        raise HTTPException(415, "Поддерживаются файлы .xlsx и .csv")
    # One byte over the limit tells a big file from one that fits: a file cut at the limit would
    # be read partly (a CSV's last price cut mid-number).
    content = await file.read(MAX_FILE + 1)
    if len(content) > MAX_FILE:
        raise HTTPException(413, "Файл больше 50 МБ")
    return content, name


def _suppliers_out(db: Session, only: int | None = None) -> list[SupplierOut]:
    prices = dict(
        db.execute(
            select(SupplierPrice.supplier_id, func.count()).group_by(SupplierPrice.supplier_id)
        ).all()
    )
    links = {
        supplier_id: (total, ignored)
        for supplier_id, total, ignored in db.execute(
            select(
                SupplierLink.supplier_id,
                func.count(),
                func.count().filter(SupplierLink.variant_id.is_(None)),
            ).group_by(SupplierLink.supplier_id)
        ).all()
    }
    last_ids = (
        select(func.max(SupplierPriceList.id)).group_by(SupplierPriceList.supplier_id)
    ).scalar_subquery()
    last = {
        pl.supplier_id: PriceListOut(
            id=pl.id,
            file_name=pl.file_name,
            uploaded_at=pl.uploaded_at,
            user_email=email,
            lines=pl.lines,
            matched=pl.matched,
            unmatched=pl.unmatched,
        )
        for pl, email in db.execute(
            select(SupplierPriceList, User.email)
            .outerjoin(User, User.id == SupplierPriceList.user_id)
            .where(SupplierPriceList.id.in_(last_ids))
        ).all()
    }
    stmt = select(Supplier).order_by(Supplier.is_main.desc(), Supplier.name)
    if only is not None:
        stmt = stmt.where(Supplier.id == only)
    return [
        SupplierOut(
            id=s.id,
            name=s.name,
            is_main=s.is_main,
            price_format=s.price_format,
            prices=prices.get(s.id, 0),
            links=links.get(s.id, (0, 0))[0] - links.get(s.id, (0, 0))[1],
            ignored=links.get(s.id, (0, 0))[1],
            last_list=last.get(s.id),
        )
        for s in db.scalars(stmt)
    ]


@router.get("/suppliers", response_model=list[SupplierOut])
def list_suppliers(db: Session = Depends(get_db)):
    return _suppliers_out(db)


def _clean_name(name: str) -> str:
    cleaned = " ".join(name.split())
    if not cleaned:
        raise HTTPException(422, "Укажите имя поставщика")
    clash = importer.supplier_column_clash(cleaned)
    if clash is not None:
        # The catalog export has a column «Цена {name}» per supplier, and the Excel import skips
        # those columns: a name that reads as a price column would silently stop importing it.
        raise HTTPException(
            422,
            f"Имя «{cleaned}» совпадает с колонкой импорта «Цена {cleaned}»: выберите другое",
        )
    return cleaned


def _name_taken(db: Session, name: str, but: int | None = None) -> None:
    stmt = select(Supplier).where(func.lower(Supplier.name) == name.casefold())
    if but is not None:
        stmt = stmt.where(Supplier.id != but)
    if db.scalar(stmt) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Поставщик «{name}» уже есть")


def _receipts_named(name: str):
    return func.lower(func.trim(StockReceipt.supplier)) == name.casefold()


def _commit_name(db: Session, name: str) -> None:
    """Two saves of the same name at once: the second one meets the unique index."""
    try:
        db.commit()
    except IntegrityError as e:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, f"Поставщик «{name}» уже есть") from e


@router.post("/suppliers", response_model=SupplierOut, status_code=status.HTTP_201_CREATED)
def create_supplier(data: SupplierIn, db: Session = Depends(get_db)):
    """Another supplier. Never the main one: the main supplier is not changed in the admin."""
    name = _clean_name(data.name)
    _name_taken(db, name)
    supplier = Supplier(name=name, is_main=False, price_format=data.price_format)
    db.add(supplier)
    _commit_name(db, name)
    return _suppliers_out(db, supplier.id)[0]


@router.patch("/suppliers/{supplier_id}", response_model=SupplierOut)
def update_supplier(supplier_id: int, data: SupplierUpdate, db: Session = Depends(get_db)):
    """A new name or price list format. Draft receipts that name the supplier follow the new
    name (their purchase prices come from its price list by name). Receipts keep only the
    supplier's name, so a supplier with posted receipts is not renamed: they would lose it (its
    delete guard and the receipts' history go by the name). The main supplier's format stays:
    its 1С list is read by it."""
    supplier = _supplier(db, supplier_id)
    if data.price_format is not None and data.price_format != supplier.price_format:
        if supplier.is_main:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Формат прайса основного поставщика не меняется"
            )
        supplier.price_format = data.price_format
    if data.name is not None:
        name = _clean_name(data.name)
        _name_taken(db, name, but=supplier.id)
        if name != supplier.name:
            # A change of letter case only keeps the receipts' name (they are matched by it
            # without case).
            if name.casefold() != supplier.name.casefold() and db.scalar(
                select(func.count()).where(
                    _receipts_named(supplier.name),
                    StockReceipt.status == DocumentStatus.posted,
                )
            ):
                raise HTTPException(
                    status.HTTP_409_CONFLICT,
                    f"По поставщику «{supplier.name}» уже проведены приёмки: имя не меняется. "
                    "Можно добавить нового поставщика",
                )
            for receipt in db.scalars(
                select(StockReceipt).where(
                    _receipts_named(supplier.name),
                    StockReceipt.status == DocumentStatus.draft,
                )
            ):
                receipt.supplier = name
            supplier.name = name
            _commit_name(db, name)
            return _suppliers_out(db, supplier.id)[0]
    db.commit()
    return _suppliers_out(db, supplier.id)[0]


@router.delete("/suppliers/{supplier_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier(supplier_id: int, db: Session = Depends(get_db)):
    """Only a supplier nothing refers to: no prices, price lists, links or receipts."""
    supplier = _supplier(db, supplier_id)
    if supplier.is_main:
        raise HTTPException(status.HTTP_409_CONFLICT, "Основного поставщика удалить нельзя")
    used = []
    if db.scalar(select(func.count()).where(SupplierPrice.supplier_id == supplier.id)):
        used.append("цены товаров")
    if db.scalar(select(func.count()).where(SupplierPriceList.supplier_id == supplier.id)):
        used.append("загруженные прайсы")
    if db.scalar(select(func.count()).where(SupplierLink.supplier_id == supplier.id)):
        used.append("сопоставление строк")
    if db.scalar(select(func.count()).where(_receipts_named(supplier.name))):
        used.append("приёмки")
    if used:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"У поставщика «{supplier.name}» есть {', '.join(used)}: удалить его нельзя",
        )
    db.delete(supplier)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _report(plan: svc.Plan, dry_run: bool, skipped: list[Unreadable]) -> PriceListReport:
    changes = plan.changes

    def rose(old, new) -> bool:
        return old is not None and new is not None and new > old

    def fell(old, new) -> bool:
        return old is not None and new is not None and new < old

    def weight(c: svc.Change) -> tuple:
        cost = abs(c.cost_new - c.cost_old) / c.cost_old if c.cost_old and c.cost_new else 0
        supplier = abs(c.supplier_new - c.supplier_old) / c.supplier_old if c.supplier_old else 0
        return (c.prices_new != c.prices_old, cost, supplier)

    return PriceListReport(
        dry_run=dry_run,
        lines=len(plan.matches),
        matched=sum(1 for m in plan.matches if m.variant is not None),
        by_barcode=sum(1 for m in plan.matches if m.by == "barcode"),
        ignored=sum(1 for m in plan.matches if m.ignored),
        duplicates=plan.duplicates,
        unmatched=[
            UnmatchedLine(
                row=m.line.row, line=m.line.text, price=m.line.price, barcode=m.line.barcode
            )
            for m in plan.matches
            if m.variant is None and not m.ignored
        ],
        supplier_new=sum(1 for c in changes if c.supplier_old is None),
        supplier_up=sum(1 for c in changes if rose(c.supplier_old, c.supplier_new)),
        supplier_down=sum(1 for c in changes if fell(c.supplier_old, c.supplier_new)),
        cost_up=sum(1 for c in changes if rose(c.cost_old, c.cost_new)),
        cost_down=sum(1 for c in changes if fell(c.cost_old, c.cost_new)),
        prices_raised=sum(1 for c in changes if c.prices_new != c.prices_old),
        prices_kept=sum(
            1 for c in changes if fell(c.cost_old, c.cost_new) and c.prices_new == c.prices_old
        ),
        remembered=sum(1 for c in changes if c.remember),
        waiting_for_main=plan.waiting_for_main,
        changes=[
            PriceChangeLine(
                variant_id=c.variant.id,
                product_id=c.variant.product_id,
                label=c.variant.label,
                line=c.line,
                supplier_old=c.supplier_old,
                supplier_new=c.supplier_new,
                cost_old=c.cost_old,
                cost_new=c.cost_new,
                retail_old=c.prices_old[0],
                retail_new=c.prices_new[0],
                wholesale_old=c.prices_old[1],
                wholesale_new=c.prices_new[1],
                bulk_old=c.prices_old[2],
                bulk_new=c.prices_new[2],
            )
            for c in sorted(changes, key=weight, reverse=True)[:CHANGES_LIMIT]
        ],
        unreadable=[UnreadableLine(row=u.row, line=u.text, value=u.value) for u in skipped],
        suspicious=[
            SuspiciousLine(
                variant_id=x.variant.id,
                product_id=x.variant.product_id,
                label=x.variant.label,
                line=x.line.text,
                cost_old=x.cost_old,
                cost_new=x.cost_new,
                reason=x.reason,
            )
            for x in plan.suspicious
        ],
        prices_not_raised=sum(1 for c in changes if c.stuck),
    )


@router.post("/suppliers/{supplier_id}/price-list", response_model=PriceListReport)
async def upload_price_list(
    supplier_id: int,
    file: UploadFile = File(...),
    dry_run: bool = Query(default=True),
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """A price list: what it changes (the default), or applied with ``dry_run=false``."""
    content, name = await _read(file)
    supplier = _supplier(db, supplier_id)

    def run() -> PriceListReport:
        lines, skipped = read_price_list_with_skips(supplier.price_format, content, name)
        plan = svc.plan_price_list(db, supplier, lines, lock=not dry_run)
        report = _report(plan, dry_run, skipped)
        if dry_run:
            db.rollback()
        else:
            svc.apply_price_list(db, supplier, plan, name, admin)
            db.commit()
        return report

    try:
        # Parsing + DB work is blocking: keep it off the event loop.
        return await run_in_threadpool(run)
    except PriceListError as e:
        db.rollback()
        raise HTTPException(422, str(e)) from e


@router.post("/suppliers/{supplier_id}/links", response_model=LinkOut)
def link_line(supplier_id: int, data: LinkIn, db: Session = Depends(get_db)):
    """Which volume a price list line is; ``variant_id`` null: «не наш товар»."""
    supplier = _supplier(db, supplier_id)
    if data.variant_id is not None:
        variant = db.get(ProductVariant, data.variant_id)
        if variant is None:
            raise HTTPException(404, "Объём не найден")
        if variant.is_decant:
            # Decants are poured from the shop's bottles: a supplier never sells one.
            raise HTTPException(422, "Строку прайса нельзя привязать к распиву")
    link = svc.link_line(db, supplier, data.line, data.variant_id)
    db.commit()
    return LinkOut(line=link.line, variant_id=link.variant_id)


@router.delete("/suppliers/{supplier_id}/links", status_code=status.HTTP_204_NO_CONTENT)
def unlink_line(
    supplier_id: int, line: str = Query(min_length=1, max_length=512), db: Session = Depends(get_db)
):
    supplier = _supplier(db, supplier_id)
    link = db.scalar(
        select(SupplierLink).where(
            SupplierLink.supplier_id == supplier.id, SupplierLink.key == line_key(line)
        )
    )
    if link is not None:
        db.delete(link)
        db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/suppliers/{supplier_id}/ignored", response_model=list[IgnoredLineOut])
def ignored_lines(
    supplier_id: int,
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    """Lines marked «не наш товар», newest first; «Вернуть» is ``DELETE …/links?line=``.
    Paging: ask for one more than a page; a full answer means there is more."""
    supplier = _supplier(db, supplier_id)
    stmt = select(SupplierLink).where(
        SupplierLink.supplier_id == supplier.id, SupplierLink.variant_id.is_(None)
    )
    if q and q.strip():
        stmt = stmt.where(SupplierLink.key.contains(line_key(q), autoescape=True))
    stmt = stmt.order_by(SupplierLink.created_at.desc(), SupplierLink.id.desc())
    return [
        IgnoredLineOut(line=link.line, created_at=link.created_at)
        for link in db.scalars(stmt.offset(offset).limit(limit))
    ]


@router.post("/suppliers/{supplier_id}/links/import", response_model=LinksReport)
async def import_links(
    supplier_id: int,
    file: UploadFile = File(...),
    dry_run: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """Links from a file (as «Скачать сопоставление» writes it)."""
    content, name = await _read(file)
    supplier = _supplier(db, supplier_id)

    def run() -> LinksReport:
        result = svc.import_links(db, supplier, content, name)
        if dry_run:
            db.rollback()
        else:
            db.commit()
        return LinksReport(
            dry_run=dry_run,
            rows=result.rows,
            linked=result.linked,
            ignored=result.ignored,
            problems=[LinkProblem(row=r, line=line, error=e) for r, line, e in result.problems],
        )

    try:
        return await run_in_threadpool(run)
    except (ValueError, KeyError, BadZipFile, InvalidFileException) as e:
        db.rollback()
        raise HTTPException(422, str(e).strip("'\"")) from e


@router.get("/suppliers/{supplier_id}/links/export")
def export_links(supplier_id: int, db: Session = Depends(get_db)):
    supplier = _supplier(db, supplier_id)
    return Response(
        content=svc.export_links(db, supplier),
        media_type=XLSX,
        headers={"Content-Disposition": 'attachment; filename="links.xlsx"'},
    )


@router.get("/products/{product_id}/supplier-prices", response_model=list[VariantSupplierPrice])
def product_supplier_prices(product_id: int, db: Session = Depends(get_db)):
    """The suppliers' prices of each volume of a product, for its card."""
    latest = dict(
        db.execute(
            select(SupplierPriceList.supplier_id, func.max(SupplierPriceList.id)).group_by(
                SupplierPriceList.supplier_id
            )
        ).all()
    )
    rows = db.execute(
        select(SupplierPrice, Supplier)
        .join(Supplier, Supplier.id == SupplierPrice.supplier_id)
        .join(ProductVariant, ProductVariant.id == SupplierPrice.variant_id)
        .where(ProductVariant.product_id == product_id)
        .order_by(SupplierPrice.variant_id, Supplier.is_main.desc(), Supplier.name)
    ).all()
    return [
        VariantSupplierPrice(
            variant_id=sp.variant_id,
            supplier_id=s.id,
            supplier=s.name,
            is_main=s.is_main,
            price=sp.price,
            price_usd=sp.price_usd,
            line=sp.line,
            updated_at=sp.updated_at,
            latest=sp.price_list_id is not None and sp.price_list_id == latest.get(s.id),
        )
        for sp, s in rows
    ]


# ---------- A product card made from a price list line ----------


def _similar_out(s: supplier_products.SimilarProduct | None) -> SimilarProductOut | None:
    return (
        SimilarProductOut(
            product_id=s.product_id,
            label=s.label,
            volumes=s.volumes,
            variants=[SimilarVariantOut(variant_id=i, label=label) for i, label in s.variants],
        )
        if s
        else None
    )


@router.post("/cards/draft", response_model=CardDraftOut)
def card_draft(data: CardDraftIn, db: Session = Depends(get_db)):
    """What a price list line (or an unknown barcode) looks like as a card, and what the site
    already has that matches it. Reads only."""
    d = supplier_products.draft(db, data.line, data.barcode)
    p = d.parsed
    return CardDraftOut(
        brand=p.brand,
        brand_id=p.brand_id,
        name=p.name,
        type=p.type,
        gender=p.gender.value if p.gender else None,
        volume_ml=p.volume_ml,
        tester=p.tester,
        barcode=d.barcode,
        product=_similar_out(d.product),
        variant_id=d.variant_id,
        variant_label=d.variant_label,
        barcode_owner=d.barcode_owner,
        similar=[_similar_out(x) for x in d.similar],  # type: ignore[misc]
    )


@router.get("/cards/suggest", response_model=CardSuggestionOut)
def suggestions_enabled():
    """Whether this server suggests cards at all (FRAGRANCE_SOURCE_URL), without a search: the
    product card shows «Фото и описание из базы ароматов» only then."""
    return CardSuggestionOut(enabled=fragrance_source.enabled())


@router.post("/cards/suggest", response_model=CardSuggestionOut)
def suggest_card(data: CardSuggestIn, background: BackgroundTasks, db: Session = Depends(get_db)):
    """The fragrances a line may be (from the fragrance database's list, kept in the shop) and
    the card of the likeliest: photo, notes, group and the shop's own description. Writes no
    product; the first call loads the list (about half a minute), and a week-old list is
    refreshed after the answer."""
    s = card_suggestions.suggest(db, data.line, data.barcode, data.brand, data.name, data.type)
    db.commit()  # the page read is kept for the next time
    if s.stale:
        background.add_task(fragrance_source.refresh_in_background)
    return CardSuggestionOut(
        enabled=s.enabled,
        candidates=[FragranceCandidateOut(**asdict(c)) for c in s.candidates],
        card=SuggestedCardOut(**asdict(s.card)) if s.card else None,
        error=s.error,
    )


@router.post("/cards/suggest/source", response_model=SuggestedCardOut)
def suggest_card_from(data: CardSourceIn, db: Session = Depends(get_db)):
    """The card of one fragrance: a suggestion the owner picked, or a pasted Parfumo or
    Fragrantica link. Fragrantica's pages are closed to servers: its link gives the photo, and
    the notes come from the same fragrance on Parfumo when the match is sure (or ``facts_url``,
    the Parfumo page the owner picked from ``matches``)."""
    if not fragrance_source.enabled():
        raise HTTPException(409, "Подсказки из базы ароматов выключены на этом сервере")
    try:
        card = card_suggestions.card_for(db, data.url, data.barcode, data.facts_url)
    except fragrance_source.SourceError as e:
        raise HTTPException(422, str(e)) from e
    db.commit()
    return SuggestedCardOut(**asdict(card))


def _take_photo(url: str) -> tuple[str | None, str | None]:
    """The suggested photo, in the shop's format and storage: (its url, or why there is none)."""
    try:
        data = fragrance_source.download_image(url)
        prepared = images.prepare_upload(data, "product")
        key = f"products/{uuid.uuid4().hex}{prepared.ext}"
        return storage.save(key, prepared.data, prepared.content_type), None
    except fragrance_source.SourceError as e:
        return None, f"Фото не скачалось: {e}"
    except images.NotAnImage as e:
        return None, f"Фото не подошло: {e}"
    except Exception:  # the bucket
        log.exception("Saving a suggested photo failed")
        return None, "Фото не сохранилось в хранилище"


@router.post("/cards/photo", response_model=UploadOut)
def take_card_photo(data: CardPhotoIn):
    """A suggestion's photo for a product the shop already has («Фото и описание из базы
    ароматов» in the product card): downloaded and made a shop photo like an upload; the card
    then saves it as its photo with PATCH. Off with the suggestions (FRAGRANCE_SOURCE_URL)."""
    if not fragrance_source.enabled():
        raise HTTPException(409, "Подсказки из базы ароматов выключены на этом сервере")
    if not fragrance_source.allowed(data.image_url):
        raise HTTPException(422, "Фото можно взять только из подсказки")
    url, note = _take_photo(data.image_url)
    if url is None:
        raise HTTPException(422, note or "Фото не скачалось")
    return UploadOut(url=url, normalized=True)


@router.post("/cards", response_model=NewCardOut, status_code=status.HTTP_201_CREATED)
def create_card(
    data: NewCardIn,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """The product (or the new volume of one the site has), its barcode and the line's link."""
    supplier = _supplier(db, data.supplier_id) if data.supplier_id is not None else None
    image_url, photo_note = None, None
    if data.image_url:
        if not fragrance_source.allowed(data.image_url):
            raise HTTPException(422, "Фото можно взять только из подсказки")
        # Before the transaction: a slow download must not hold the rows.
        image_url, photo_note = _take_photo(data.image_url)
    try:
        gender = Gender(data.gender) if data.gender else None
    except ValueError as e:
        raise HTTPException(422, "Неизвестный пол") from e
    card = supplier_products.NewCard(
        brand=data.brand,
        name=data.name,
        volume_ml=data.volume_ml,
        type=data.type,
        gender=gender,
        category_id=data.category_id,
        option=data.option.strip(),
        tester=data.tester,
        barcode=data.barcode,
        retail_price=data.retail_price,
        wholesale_price=data.wholesale_price,
        bulk_price=data.bulk_price,
        image_url=image_url,
        description=data.description,
        top_notes=data.top_notes,
        mid_notes=data.mid_notes,
        base_notes=data.base_notes,
        group=data.group,
    )
    try:
        made = supplier_products.create(db, supplier, data.line, card, admin)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    # A new perfume's decants (or an old card that just got its photo) show its bottle. A volume
    # added to a product whose photo stays draws nothing: that would redraw a VPS composite.
    if made.product_created or made.photo_set:
        background.add_task(decant_composite.refresh_in_background, made.product_id)
    return NewCardOut(
        product_id=made.product_id,
        variant_id=made.variant_id,
        label=made.label,
        product_created=made.product_created,
        brand_created=made.brand_created,
        photo_note=photo_note,
    )


@router.delete("/cards/{variant_id}", status_code=status.HTTP_204_NO_CONTENT)
def undo_card(
    variant_id: int,
    product_created: bool = Query(default=False),
    brand_created: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """Take back a card made by ``POST /cards`` while nothing else uses it."""
    try:
        supplier_products.undo(db, variant_id, product_created, brand_created)
        db.commit()
    except HTTPException:
        db.rollback()
        raise
    return Response(status_code=status.HTTP_204_NO_CONTENT)
