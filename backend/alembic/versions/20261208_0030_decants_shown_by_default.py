"""the shop-wide decants switch is on by default (a new install shows ticked, priced decants)

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-08 23:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0030"
down_revision: str | Sequence[str] | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# Only the default of one column changes, no row is touched: yes.
backward_compatible = True


def upgrade() -> None:
    op.alter_column(
        "pricing_settings", "show_decants", existing_type=sa.Boolean(), server_default="true"
    )


def downgrade() -> None:
    op.alter_column(
        "pricing_settings", "show_decants", existing_type=sa.Boolean(), server_default="false"
    )
