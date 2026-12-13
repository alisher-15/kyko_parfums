import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import text

from alembic import command
from app.db import engine
from app.migrations import alembic_config, migrate

SCRIPT = ScriptDirectory.from_config(alembic_config())


def test_every_migration_says_whether_older_code_still_works():
    for rev in SCRIPT.walk_revisions():
        assert isinstance(getattr(rev.module, "backward_compatible", None), bool), rev.revision


def marker() -> str:
    with engine.connect() as conn:
        return conn.scalar(text("SELECT min_code_revision FROM schema_compat"))


def test_database_records_the_oldest_code_it_can_run_with():
    # 0003 is the newest migration that older code can't run on (0004 and 0005 only add things).
    assert marker() == "0003"

    # The marker follows downgrades and upgrades.
    cfg = alembic_config()
    command.downgrade(cfg, "0004")
    command.upgrade(cfg, "head")
    assert marker() == "0003"


def test_a_rate_misread_by_the_first_parser_is_forgotten():
    # 0012 drops the mig.kz rate that was read wrongly, and keeps what the admin set.
    cfg = alembic_config()
    command.downgrade(cfg, "0011")
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO exchange_rates (id, source_rate, source_updated_at, checked_at, "
                "source_error, adjustment, manual_rate) "
                "VALUES (1, 500.50, now(), now(), 'x', 5, 441.90)"
            )
        )
    command.upgrade(cfg, "head")
    with engine.connect() as conn:
        row = conn.execute(text("SELECT * FROM exchange_rates")).one()
    assert (row.source_rate, row.source_updated_at, row.checked_at, row.source_error) == (
        None,
        None,
        None,
        None,
    )
    assert (float(row.adjustment), float(row.manual_rate)) == (5, 441.9)


@pytest.fixture
def newer_database():
    """newer_database(revision, min_code) pretends a newer deploy migrated the database."""
    with engine.connect() as conn:
        saved = (conn.scalar(text("SELECT version_num FROM alembic_version")), marker())

    def _set(revision: str, min_code: str) -> None:
        with engine.begin() as conn:
            conn.execute(text("UPDATE alembic_version SET version_num = :v"), {"v": revision})
            conn.execute(text("UPDATE schema_compat SET min_code_revision = :v"), {"v": min_code})

    yield _set
    _set(*saved)


def test_migrate_at_head_does_nothing():
    assert migrate() == 0


def test_starts_on_a_newer_database_that_still_works_with_this_code(newer_database, capsys):
    # A deploy added backward compatible migrations, failed, and the platform kept this build.
    newer_database("9999", "0003")
    assert migrate() == 0
    assert "starting without migrations" in capsys.readouterr().err


def test_refuses_a_newer_database_that_needs_newer_code(newer_database, capsys):
    newer_database("9999", "9998")
    assert migrate() == 1
    assert "not starting" in capsys.readouterr().err


def test_new_event_kinds_go_with_a_downgrade():
    # 0027 lets the statistics keep visits and WhatsApp clicks; going back drops those rows,
    # since the older check can't hold them, and keeps the rest.
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO analytics_events (kind, device, platform, product_id, props) VALUES "
                "('view', 'device-01', 'web', 1, NULL), "
                "('session_start', 'device-01', 'web', NULL, '{\"source\": \"ig\"}')"
            )
        )
    cfg = alembic_config()
    command.downgrade(cfg, "0026")
    with engine.connect() as conn:
        assert conn.scalars(text("SELECT kind FROM analytics_events")).all() == ["view"]
    command.upgrade(cfg, "head")
    assert marker() == "0003"
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO analytics_events (kind, device, platform) "
                "VALUES ('whatsapp_click', 'device-01', 'ios')"
            )
        )
        conn.execute(text("DELETE FROM analytics_events"))


def test_the_models_match_the_migrations():
    # `alembic check`: autogenerate finds nothing to add, drop or change between the models and
    # the migrated database (a column or index written in one and forgotten in the other).
    command.check(alembic_config())
