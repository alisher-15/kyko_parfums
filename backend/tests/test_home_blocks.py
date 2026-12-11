"""The home page constructor: «Главная страница» in the admin panel and GET /api/home."""

from datetime import timedelta

import pytest
from sqlalchemy import text

from alembic import command
from app.db import engine
from app.migrations import alembic_config
from app.models import HomeBlock, UserRole
from app.services import home
from app.services.promotions import shop_today

DEFAULT_ORDER = [
    "promotions",
    "trust",
    "start",
    "hits",
    "testers",
    "decants",
    "choice",
    "budget",
    "consult",
    "recent",
    "brands",
]


def public(client, headers=None) -> list[dict]:
    r = client.get("/api/home", headers=headers or {})
    assert r.status_code == 200, r.text
    return r.json()["blocks"]


def keys(blocks) -> list[str]:
    return [b["key"] for b in blocks]


def admin_blocks(client, headers) -> list[dict]:
    r = client.get("/api/admin/home-blocks", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def editable(blocks) -> list[dict]:
    """The GET answer as a PUT body."""
    fields = ("key", "hidden", "title", "subtitle", "starts_on", "ends_on", "audience")
    return [{f: b[f] for f in fields} for b in blocks]


def put(client, headers, blocks):
    return client.put("/api/admin/home-blocks", json={"blocks": blocks}, headers=headers)


@pytest.fixture
def owner(auth):
    return auth(UserRole.admin)


def test_defaults_are_todays_home_page(client, owner):
    assert [b.key for b in home.BLOCKS] == DEFAULT_ORDER
    # Nobody arranged anything (the tests start with an empty table): every block, own words.
    assert public(client) == [{"key": k, "title": None, "subtitle": None} for k in DEFAULT_ORDER]
    blocks = admin_blocks(client, owner)
    assert keys(blocks) == DEFAULT_ORDER
    assert [b["position"] for b in blocks] == list(range(len(DEFAULT_ORDER)))
    hits = blocks[3]
    assert hits == {
        "key": "hits",
        "position": 3,
        "hidden": False,
        "title": None,
        "subtitle": None,
        "starts_on": None,
        "ends_on": None,
        "audience": "all",
        "default_title": "Хиты продаж",
        "default_subtitle": "Что чаще всего покупают у нас",
        "titled": True,
    }
    assert [b["titled"] for b in blocks[:3]] == [False, False, True]


def test_migration_writes_the_default_order():
    cfg = alembic_config()
    command.downgrade(cfg, "0031")
    with engine.connect() as conn:
        assert not conn.scalar(text("SELECT to_regclass('home_blocks') IS NOT NULL"))
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        rows = conn.execute(
            text("SELECT key, hidden, title, audience FROM home_blocks ORDER BY position")
        ).all()
    assert [r.key for r in rows] == DEFAULT_ORDER
    assert {(r.hidden, r.title, r.audience) for r in rows} == {(False, None, "all")}


def test_owner_reorders_hides_and_renames(client, owner):
    blocks = editable(admin_blocks(client, owner))
    by_key = {b["key"]: b for b in blocks}
    by_key["hits"]["hidden"] = True
    by_key["testers"]["title"] = "  Тестеры со скидкой  "
    by_key["testers"]["subtitle"] = "   "  # blank: the block's own hint
    by_key["choice"]["subtitle"] = "Советуем"
    # A block without a heading keeps no words.
    by_key["trust"]["title"] = "Почему мы"
    order = ["brands"] + [k for k in DEFAULT_ORDER if k != "brands"]
    r = put(client, owner, [by_key[k] for k in order])
    assert r.status_code == 200, r.text
    saved = r.json()
    assert keys(saved) == order
    assert saved == admin_blocks(client, owner)
    saved_by_key = {b["key"]: b for b in saved}
    assert saved_by_key["testers"]["title"] == "Тестеры со скидкой"
    assert saved_by_key["testers"]["subtitle"] is None
    assert saved_by_key["trust"]["title"] is None

    shown = public(client)
    assert keys(shown) == [k for k in order if k != "hits"]
    shown_by_key = {b["key"]: b for b in shown}
    assert shown_by_key["testers"] == {
        "key": "testers",
        "title": "Тестеры со скидкой",
        "subtitle": None,
    }
    assert shown_by_key["choice"]["subtitle"] == "Советуем"
    assert shown_by_key["trust"]["title"] is None


def test_dates_window_in_the_shops_time_zone(client, owner, db):
    today = shop_today(db)
    blocks = editable(admin_blocks(client, owner))
    by_key = {b["key"]: b for b in blocks}
    by_key["hits"].update(starts_on=(today + timedelta(days=1)).isoformat())  # not yet
    by_key["testers"].update(ends_on=(today - timedelta(days=1)).isoformat())  # over
    by_key["decants"].update(starts_on=today.isoformat(), ends_on=today.isoformat())  # today only
    by_key["choice"].update(ends_on=today.isoformat())  # its last day
    assert put(client, owner, blocks).status_code == 200
    shown = keys(public(client))
    assert "hits" not in shown and "testers" not in shown
    assert "decants" in shown and "choice" in shown


def test_audience(client, owner, auth):
    blocks = editable(admin_blocks(client, owner))
    by_key = {b["key"]: b for b in blocks}
    by_key["budget"]["audience"] = "retail"
    by_key["brands"]["audience"] = "wholesale"
    assert put(client, owner, blocks).status_code == 200

    retail_view = ["budget"]
    wholesale_view = ["brands"]
    for headers, sees, misses in (
        (None, retail_view, wholesale_view),  # a guest
        (auth(UserRole.retail), retail_view, wholesale_view),
        (owner, retail_view, wholesale_view),  # staff are not wholesale buyers
        (auth(UserRole.cashier), retail_view, wholesale_view),
        (auth(UserRole.wholesale), wholesale_view, retail_view),
        (auth(UserRole.bulk_wholesale), wholesale_view, retail_view),
    ):
        shown = keys(public(client, headers))
        assert all(k in shown for k in sees), (headers, shown)
        assert not any(k in shown for k in misses), (headers, shown)
        assert "hits" in shown


def test_validation(client, owner, db):
    blocks = editable(admin_blocks(client, owner))
    today = shop_today(db)

    r = put(client, owner, blocks[:-1])  # a block left out
    assert r.status_code == 422
    assert "все блоки" in r.json()["detail"]
    r = put(client, owner, blocks + [blocks[0]])
    assert r.status_code == 422
    assert "дважды" in r.json()["detail"]
    r = put(client, owner, blocks + [{**blocks[0], "key": "stories"}])
    assert r.status_code == 422
    assert "stories" in r.json()["detail"]

    bad_dates = [dict(b) for b in blocks]
    bad_dates[3].update(
        starts_on=today.isoformat(), ends_on=(today - timedelta(days=1)).isoformat()
    )
    r = put(client, owner, bad_dates)
    assert r.status_code == 422
    assert "раньше, чем начнётся" in r.text

    bad_audience = [dict(b) for b in blocks]
    bad_audience[0]["audience"] = "vip"
    assert put(client, owner, bad_audience).status_code == 422
    too_long = [dict(b) for b in blocks]
    too_long[3]["title"] = "Х" * 121
    assert put(client, owner, too_long).status_code == 422

    # Nothing of it was saved.
    assert editable(admin_blocks(client, owner)) == blocks
    assert keys(public(client)) == DEFAULT_ORDER


def test_only_the_owner_arranges_the_home_page(client, auth):
    for role in (UserRole.retail, UserRole.wholesale, UserRole.cashier, UserRole.warehouse):
        h = auth(role)
        assert client.get("/api/admin/home-blocks", headers=h).status_code == 403
        assert put(client, h, []).status_code == 403
        assert client.post("/api/admin/home-blocks/reset", headers=h).status_code == 403
    assert client.get("/api/admin/home-blocks").status_code in (401, 403)


def test_reset(client, owner, db):
    today = shop_today(db)
    blocks = editable(admin_blocks(client, owner))
    blocks.reverse()
    for b in blocks:
        b.update(
            hidden=True,
            title="Своё",
            subtitle="Своя подсказка",
            starts_on=today.isoformat(),
            ends_on=today.isoformat(),
            audience="wholesale",
        )
    assert put(client, owner, blocks).status_code == 200
    assert public(client) == []

    r = client.post("/api/admin/home-blocks/reset", headers=owner)
    assert r.status_code == 200, r.text
    assert keys(r.json()) == DEFAULT_ORDER
    assert {
        (b["hidden"], b["title"], b["subtitle"], b["starts_on"], b["ends_on"], b["audience"])
        for b in r.json()
    } == {(False, None, None, None, None, "all")}
    assert public(client) == [{"key": k, "title": None, "subtitle": None} for k in DEFAULT_ORDER]


def test_unknown_rows_are_skipped_and_missing_blocks_come_last(client, owner, db):
    # A newer build's block (the deploy was rolled back) and only some of today's blocks.
    db.add_all(
        [
            HomeBlock(key="stories", position=0, title="Сторис"),
            HomeBlock(key="brands", position=1),
            HomeBlock(key="hits", position=2, title="Бестселлеры"),
        ]
    )
    db.commit()
    rest = [k for k in DEFAULT_ORDER if k not in ("brands", "hits")]
    assert keys(public(client)) == ["brands", "hits", *rest]
    assert public(client)[1]["title"] == "Бестселлеры"
    blocks = admin_blocks(client, owner)
    assert keys(blocks) == ["brands", "hits", *rest]
    assert [b["position"] for b in blocks] == list(range(len(DEFAULT_ORDER)))

    # Saving writes the missing rows and leaves the newer build's row alone.
    assert put(client, owner, editable(blocks)).status_code == 200
    db.expire_all()
    stories = db.query(HomeBlock).filter_by(key="stories").one()
    assert stories.title == "Сторис"
    assert db.query(HomeBlock).count() == len(DEFAULT_ORDER) + 1
