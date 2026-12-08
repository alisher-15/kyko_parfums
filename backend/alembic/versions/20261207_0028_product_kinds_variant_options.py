"""product kinds: accessories; a variant without a volume, named by an option

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-07 22:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0028"
down_revision: str | Sequence[str] | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# A looser category_kind check, nullable volumes, a server-default column and a unique index
# that allows more than the constraint it replaces: yes.
backward_compatible = True

OLD_KINDS = ("perfume", "cosmetics")
NEW_KINDS = (*OLD_KINDS, "accessories")
# The shop's sections that hold bags and other things without a volume.
ACCESSORY_SECTIONS = ("аксессуары", "косметички")


def _kind_check(values: tuple[str, ...]) -> str:
    return "kind IN (" + ", ".join(f"'{v}'" for v in values) + ")"


def upgrade() -> None:
    op.drop_constraint("category_kind", "categories", type_="check")
    op.create_check_constraint("category_kind", "categories", _kind_check(NEW_KINDS))
    # The sections of accessories and their subtrees become the new kind.
    op.execute(
        sa.text(
            "WITH RECURSIVE sub AS ("
            " SELECT id FROM categories WHERE parent_id IS NULL AND lower(name) IN :names"
            " UNION ALL SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id"
            ") UPDATE categories SET kind = 'accessories' WHERE id IN (SELECT id FROM sub)"
        ).bindparams(sa.bindparam("names", ACCESSORY_SECTIONS, expanding=True))
    )

    op.alter_column("product_variants", "volume_ml", existing_type=sa.Integer(), nullable=True)
    op.add_column(
        "product_variants",
        sa.Column("option", sa.String(64), nullable=False, server_default=""),
    )
    op.drop_constraint("uq_variant_product_volume_tester", "product_variants", type_="unique")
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

    op.alter_column("order_items", "volume_ml", existing_type=sa.Integer(), nullable=True)
    op.add_column(
        "order_items", sa.Column("option", sa.String(64), nullable=False, server_default="")
    )


def downgrade() -> None:
    op.drop_column("order_items", "option")
    op.execute("UPDATE order_items SET volume_ml = 0 WHERE volume_ml IS NULL")
    op.alter_column("order_items", "volume_ml", existing_type=sa.Integer(), nullable=False)

    op.drop_index("uq_variant_product_volume_option_tester", table_name="product_variants")
    op.drop_column("product_variants", "option")
    # Variants without a volume, or told apart by their option only, get a made-up volume
    # (a million plus the id, plainly not a real one) rather than being deleted with their stock.
    op.execute(
        "UPDATE product_variants SET volume_ml = 1000000 + id WHERE volume_ml IS NULL OR id NOT IN"
        " (SELECT min(id) FROM product_variants GROUP BY product_id, volume_ml, is_tester)"
    )
    op.alter_column("product_variants", "volume_ml", existing_type=sa.Integer(), nullable=False)
    op.create_unique_constraint(
        "uq_variant_product_volume_tester",
        "product_variants",
        ["product_id", "volume_ml", "is_tester"],
    )

    op.execute("UPDATE categories SET kind = 'cosmetics' WHERE kind = 'accessories'")
    op.drop_constraint("category_kind", "categories", type_="check")
    op.create_check_constraint("category_kind", "categories", _kind_check(OLD_KINDS))
