"""The home page constructor: which blocks the home page shows, in what order and with which words.

The site and the app draw the blocks; the owner only arranges them in «Главная страница»: the
order, hidden or shown, a title and a hint of their own, the dates a block runs and who sees it
(table home_blocks). A NULL title or subtitle means the block's own words, which the clients
keep, so a client also works on its own when the answer doesn't come (the default order).

BLOCKS is the list the code knows. A known block with no row yet (one added after the owner last
saved) goes to the end with its defaults, so a new block shows up without a migration; a row
whose key this code doesn't know (written by a newer build, before a rollback) is skipped and
kept.
"""

from dataclasses import dataclass
from datetime import date

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import HomeAudience, HomeBlock, User, UserRole
from app.services.promotions import shop_today


@dataclass(frozen=True)
class BlockDef:
    key: str
    default_title: str
    default_subtitle: str | None
    # False: the block has no heading (banners, the trust row), so its words can't be changed.
    titled: bool


# Today's order on the site (app/page.tsx) and in the app (home screen), with their own words
# (home-sections.tsx, components/home.tsx). The search stays above everything and is no block.
BLOCKS: tuple[BlockDef, ...] = (
    BlockDef("promotions", "Баннеры акций", None, False),
    BlockDef("trust", "Почему Kyko", None, False),
    BlockDef("start", "С чего начнём?", None, True),
    BlockDef("hits", "Хиты продаж", "Что чаще всего покупают у нас", True),
    BlockDef(
        "testers",
        "Тестеры — тот же аромат дешевле",
        "Оригинальный парфюм в простой упаковке: без крышки или коробки",
        True,
    ),
    BlockDef(
        "decants",
        "Распивы — попробовать аромат",
        "Оригинальный парфюм в маленьком атомайзере",
        True,
    ),
    BlockDef("choice", "Выбор Kyko", "Что мы советуем сами", True),
    BlockDef("budget", "Подарок по бюджету", None, True),
    BlockDef(
        "consult",
        "Не знаете, что выбрать?",
        "Расскажите, какие ароматы нравятся и для кого подарок, — подберём несколько вариантов "
        "и пришлём фото и цены. Бесплатно.",
        True,
    ),
    BlockDef("recent", "Вы смотрели", None, True),
    BlockDef("brands", "Бренды", None, True),
)
BY_KEY = {b.key: b for b in BLOCKS}

WHOLESALE_ROLES = frozenset({UserRole.wholesale, UserRole.bulk_wholesale})


@dataclass(frozen=True)
class Block:
    """One block as the owner set it (or its defaults), with what the code knows of it."""

    definition: BlockDef
    hidden: bool = False
    title: str | None = None
    subtitle: str | None = None
    starts_on: date | None = None
    ends_on: date | None = None
    audience: HomeAudience = HomeAudience.all

    @property
    def key(self) -> str:
        return self.definition.key


def load(db: Session) -> list[Block]:
    """Every known block in the owner's order; the ones with no row yet at the end."""
    rows = db.scalars(select(HomeBlock).order_by(HomeBlock.position, HomeBlock.id)).all()
    blocks: list[Block] = []
    seen: set[str] = set()
    for row in rows:
        definition = BY_KEY.get(row.key)
        if definition is None or row.key in seen:
            continue
        seen.add(row.key)
        blocks.append(
            Block(
                definition=definition,
                hidden=row.hidden,
                # A block without a heading has no words of its own, whatever the row says.
                title=row.title if definition.titled else None,
                subtitle=row.subtitle if definition.titled else None,
                starts_on=row.starts_on,
                ends_on=row.ends_on,
                audience=HomeAudience(row.audience),
            )
        )
    blocks += [Block(definition=d) for d in BLOCKS if d.key not in seen]
    return blocks


def _sees(audience: HomeAudience, user: User | None) -> bool:
    if audience == HomeAudience.all:
        return True
    wholesale = user is not None and user.role in WHOLESALE_ROLES
    return wholesale if audience == HomeAudience.wholesale else not wholesale


def visible(db: Session, user: User | None) -> list[Block]:
    """The blocks this viewer's home page shows today, in order."""
    today = shop_today(db)
    return [
        b
        for b in load(db)
        if not b.hidden
        and (b.starts_on is None or b.starts_on <= today)
        and (b.ends_on is None or b.ends_on >= today)
        and _sees(b.audience, user)
    ]


def save(db: Session, blocks: list[Block]) -> None:
    """Write the blocks in this order (every known block, once). Rows of unknown keys stay.

    One INSERT … ON CONFLICT (key) DO UPDATE per block, so two first saves at once (the site's
    and the app's admin, both before any row exists) don't both insert a key and fail on the
    unique constraint: the later one just updates the row.
    """
    for position, block in enumerate(blocks):
        titled = block.definition.titled
        values = {
            "position": position,
            "hidden": block.hidden,
            "title": block.title if titled else None,
            "subtitle": block.subtitle if titled else None,
            "starts_on": block.starts_on,
            "ends_on": block.ends_on,
            "audience": block.audience.value,
        }
        statement = insert(HomeBlock).values(key=block.key, **values)
        db.execute(
            statement.on_conflict_do_update(
                index_elements=[HomeBlock.key],
                set_={name: statement.excluded[name] for name in values},
            )
        )
    db.commit()
    # The statements went past the session: rows it holds are read again when next used.
    db.expire_all()


def reset(db: Session) -> None:
    """Back to how the home page was before the constructor: default order, all shown."""
    save(db, [Block(definition=d) for d in BLOCKS])
