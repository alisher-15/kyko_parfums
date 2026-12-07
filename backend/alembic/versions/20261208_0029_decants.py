"""decants (распивы): a variant flag, a switch to show them to customers

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-08 01:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0029"
down_revision: str | Sequence[str] | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# Server-default columns and a unique index that allows more than the one it replaces: yes.
backward_compatible = True


def upgrade() -> None:
    op.add_column(
        "product_variants",
        sa.Column("is_decant", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.add_column(
        "order_items", sa.Column("is_decant", sa.Boolean(), nullable=False, server_default="false")
    )
    op.add_column(
        "pricing_settings",
        sa.Column("show_decants", sa.Boolean(), nullable=False, server_default="false"),
    )
    op.create_check_constraint(
        "ck_variant_decant_not_tester",
        "product_variants",
        "NOT (is_decant AND is_tester)",
    )
    op.drop_index("uq_variant_product_volume_option_tester", table_name="product_variants")
    op.create_index(
        "uq_variant_product_volume_option_tester",
        "product_variants",
        [
            "product_id",
            sa.text("coalesce(volume_ml, 0)"),
            sa.text("lower(option)"),
            "is_tester",
            "is_decant",
        ],
        unique=True,
    )


def downgrade() -> None:
    # Decants have no place before this migration: they go (orders keep their snapshot).
    op.execute("DELETE FROM product_variants WHERE is_decant")
    op.drop_index("uq_variant_product_volume_option_tester", table_name="product_variants")
    op.create_index(
        "uq_variant_product_volume_option_tester",
        "product_variants",
        [
            "product_id",
            sa.text("coalesce(volume_ml, 0)"),
            sa.text("lower(option)"),
            "is_tester",
        ],
        unique=True,
    )
    op.drop_constraint("ck_variant_decant_not_tester", "product_variants", type_="check")
    op.drop_column("pricing_settings", "show_decants")
    op.drop_column("order_items", "is_decant")
    op.drop_column("product_variants", "is_decant")
