"""analytics sessions and WhatsApp clicks; where an online order came from

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-07 12:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0027"
down_revision: str | Sequence[str] | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# Nullable columns, an index and a looser event_kind check: yes.
backward_compatible = True

OLD_KINDS = ("view", "search", "cart")
NEW_KINDS = (*OLD_KINDS, "session_start", "whatsapp_click")


def _kind_check(values: tuple[str, ...]) -> str:
    return "kind IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def upgrade() -> None:
    op.drop_constraint("event_kind", "analytics_events", type_="check")
    op.create_check_constraint("event_kind", "analytics_events", _kind_check(NEW_KINDS))
    op.add_column("analytics_events", sa.Column("app_version", sa.String(32), nullable=True))
    op.add_column("analytics_events", sa.Column("props", postgresql.JSONB(), nullable=True))
    op.create_index(
        "ix_analytics_events_kind_created_at", "analytics_events", ["kind", "created_at"]
    )

    op.add_column("orders", sa.Column("platform", sa.String(16), nullable=True))
    op.add_column("orders", sa.Column("app_version", sa.String(32), nullable=True))
    op.add_column("orders", sa.Column("source", sa.String(100), nullable=True))
    op.add_column("orders", sa.Column("medium", sa.String(100), nullable=True))
    op.add_column("orders", sa.Column("campaign", sa.String(100), nullable=True))


def downgrade() -> None:
    for column in ("campaign", "medium", "source", "app_version", "platform"):
        op.drop_column("orders", column)
    op.drop_index("ix_analytics_events_kind_created_at", table_name="analytics_events")
    op.drop_column("analytics_events", "props")
    op.drop_column("analytics_events", "app_version")
    op.execute(
        "DELETE FROM analytics_events WHERE kind NOT IN ("
        + ", ".join(f"'{v}'" for v in OLD_KINDS)
        + ")"
    )
    op.drop_constraint("event_kind", "analytics_events", type_="check")
    op.create_check_constraint("event_kind", "analytics_events", _kind_check(OLD_KINDS))
