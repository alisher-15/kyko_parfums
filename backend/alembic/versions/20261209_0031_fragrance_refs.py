"""fragrance database references and pages for suggested cards from price list lines

Revision ID: 0031
Revises: 0030
Create Date: 2026-12-09 12:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0031"
down_revision: str | Sequence[str] | None = "0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# Two new tables nothing older reads: yes.
backward_compatible = True


def upgrade() -> None:
    op.create_table(
        "fragrance_refs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("brand_slug", sa.String(255), nullable=False),
        sa.Column("name_slug", sa.String(512), nullable=False),
        sa.Column("brand_key", sa.String(255), nullable=False),
        sa.Column("name_key", sa.String(512), nullable=False),
        sa.Column(
            "loaded_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index("ix_fragrance_refs_brand_key", "fragrance_refs", ["brand_key"])
    op.create_table(
        "fragrance_pages",
        sa.Column("url", sa.String(1024), primary_key=True),
        sa.Column("data", postgresql.JSONB(), nullable=False),
        sa.Column(
            "fetched_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_table("fragrance_pages")
    op.drop_index("ix_fragrance_refs_brand_key", table_name="fragrance_refs")
    op.drop_table("fragrance_refs")
