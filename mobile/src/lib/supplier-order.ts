import type { SupplierOrder, SupplierOrderLine } from "./admin-types";

/**
 * «Заказ поставщику» as the owner edits it: each volume ticked or not, with its quantity as
 * typed. The supplier's own lines start ticked with the suggested quantity; volumes no supplier
 * has a price for start unticked. The site has the same (frontend/src/lib/supplier-order.ts); tests/supplier-order.test.mjs
 * runs it in Node.
 */
export type Picks = Record<number, { on: boolean; quantity: string }>;

export function startPicks(order: SupplierOrder): Picks {
  const picks: Picks = {};
  for (const l of order.lines) picks[l.variant_id] = { on: true, quantity: String(l.quantity) };
  for (const l of order.no_price) picks[l.variant_id] = { on: false, quantity: String(l.quantity) };
  return picks;
}

const quantityOf = (text: string | undefined) => {
  const n = Math.floor(Number(text));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100_000) : 0;
};

/** What goes into the Excel file and the receipt: ticked lines with a quantity above 0. */
export function orderItems(
  picks: Picks,
  lines: SupplierOrderLine[],
): { variant_id: number; quantity: number }[] {
  return lines
    .filter((l) => picks[l.variant_id]?.on)
    .map((l) => ({ variant_id: l.variant_id, quantity: quantityOf(picks[l.variant_id]?.quantity) }))
    .filter((i) => i.quantity > 0);
}

export function orderTotals(
  picks: Picks,
  lines: SupplierOrderLine[],
): { lines: number; quantity: number; sum: number; unpriced: number } {
  const byId = new Map(lines.map((l) => [l.variant_id, l]));
  let quantity = 0;
  let sum = 0;
  let unpriced = 0;
  const items = orderItems(picks, lines);
  for (const i of items) {
    quantity += i.quantity;
    const price = byId.get(i.variant_id)?.price ?? null;
    if (price === null) unpriced += 1;
    else sum += price * i.quantity;
  }
  return { lines: items.length, quantity, sum, unpriced };
}
