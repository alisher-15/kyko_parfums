"""order payments marked by staff, orders taken in WhatsApp, return keys, count baselines

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-13 12:00:00

* ``orders.paid_at`` / ``paid_by_id`` / ``paid_amount``: the payment of an order not sold at the
  till, marked by the owner or a cashier (method in ``payment_method``), counted in «Итоги смены».
* ``orders.fiscal_receipt``: the number of the fiscal check printed by the cash register, a note.
* ``orders.taken_via``: an order the staff entered for a customer (WhatsApp, Instagram, phone…).
* ``order_returns.request_key``: a retried return gives back the one already recorded.
* ``stock_count_items.baseline``: what the shop expected on the shelf when the line was counted,
  so a sale or a receipt between the scan and the posting is not lost or doubled.

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0037"
down_revision: str | Sequence[str] | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None
# Can the code from before this migration run on the schema after it? See app/migrations.py.
# Nullable columns, a CHECK on one of them and a unique key on another: yes (older code never
# writes them).
backward_compatible = True

TAKEN_VIA = ("whatsapp", "instagram", "phone", "other")


def upgrade() -> None:
    op.add_column("orders", sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "orders",
        sa.Column(
            "paid_by_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL", name="fk_orders_paid_by_id_users"),
            nullable=True,
        ),
    )
    op.add_column("orders", sa.Column("paid_amount", sa.Numeric(12, 2), nullable=True))
    op.add_column("orders", sa.Column("fiscal_receipt", sa.String(64), nullable=True))
    op.add_column("orders", sa.Column("taken_via", sa.String(32), nullable=True))
    op.create_check_constraint(
        "order_taken_via",
        "orders",
        "taken_via IN (" + ", ".join(f"'{v}'" for v in TAKEN_VIA) + ")",
    )
    op.create_index("ix_orders_paid_at", "orders", ["paid_at"])

    op.add_column("order_returns", sa.Column("request_key", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_order_returns_request_key", "order_returns", ["request_key"])

    op.add_column("stock_count_items", sa.Column("baseline", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("stock_count_items", "baseline")
    op.drop_constraint("uq_order_returns_request_key", "order_returns", type_="unique")
    op.drop_column("order_returns", "request_key")
    op.drop_index("ix_orders_paid_at", table_name="orders")
    op.drop_constraint("order_taken_via", "orders", type_="check")
    for column in ("taken_via", "fiscal_receipt", "paid_amount", "paid_by_id", "paid_at"):
        op.drop_column("orders", column)
