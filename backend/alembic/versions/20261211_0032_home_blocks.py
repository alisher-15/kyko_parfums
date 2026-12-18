"""home page constructor: the order, visibility, titles, dates and audience of the home blocks

Revision ID: 0032
Revises: 0031
Create Date: 2026-12-11 12:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0032"
down_revision: str | Sequence[str] | None = "0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# A new table nothing older reads: yes.
backward_compatible = True

# The home page's blocks as they were before the constructor, top to bottom. Written out here
# rather than read from services/home.py, so this migration keeps doing what it did when the list
# there changes.
KEYS = (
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
)


def upgrade() -> None:
    table = op.create_table(
        "home_blocks",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("key", sa.String(32), nullable=False, unique=True),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("hidden", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("title", sa.String(120), nullable=True),
        sa.Column("subtitle", sa.String(200), nullable=True),
        sa.Column("starts_on", sa.Date(), nullable=True),
        sa.Column("ends_on", sa.Date(), nullable=True),
        sa.Column("audience", sa.String(16), server_default="all", nullable=False),
        sa.CheckConstraint(
            "audience IN ('all', 'retail', 'wholesale')", name="ck_home_block_audience"
        ),
    )
    op.bulk_insert(table, [{"key": key, "position": i} for i, key in enumerate(KEYS)])


def downgrade() -> None:
    op.drop_table("home_blocks")
