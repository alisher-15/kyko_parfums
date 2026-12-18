/**
 * The order edit panel's choice of a volume (the app's src/lib/order-edit.ts is the same code,
 * tested in its tests/order-edit.test.mjs). An order holds one line per volume, as at checkout
 * (backend services/orders.edit_items), so a volume picked in «+ Добавить товар» or «Другой
 * объём» goes onto the line that already holds it, or brings back its removed line (with the
 * price the buyer had), and only otherwise becomes a new line. Units are never dropped.
 */

/** The most a line holds in the panels (the server takes up to 10 000). */
export const MAX_LINE_QTY = 9999;

export interface EditLine {
  id: number;
  variant_id: number | null;
}

export interface Picked {
  variant_id: number;
  quantity: number;
}

export interface PickResult<A extends Picked> {
  qty: Record<number, number>;
  added: A[];
  /** line: raised the line holding the volume; restored: brought a removed line back;
   * added: raised a volume already added in the panel; new: a new line; same: nothing to do. */
  how: "line" | "restored" | "added" | "new" | "same";
  /** The line or added volume the units went to, and its quantity now. */
  lineId?: number;
  quantity: number;
}

/**
 * `pick` (with the units to put in) chosen for the order: from «Другой объём» of line `from`
 * (its units move: pass them in `pick.quantity`), or from «+ Добавить товар» (no `from`).
 */
export function pickVolume<A extends Picked>(
  lines: EditLine[],
  qty: Record<number, number>,
  added: A[],
  pick: A,
  from?: number,
): PickResult<A> {
  const source = from === undefined ? undefined : lines.find((l) => l.id === from);
  if (source && source.variant_id === pick.variant_id) {
    return { qty, added, how: "same", lineId: from, quantity: qty[from!] ?? 0 };
  }
  const next = { ...qty };
  if (from !== undefined) next[from] = 0;
  const units = pick.quantity;
  const cap = (n: number) => Math.min(n, MAX_LINE_QTY);
  const same = lines.filter((l) => l.variant_id === pick.variant_id && l.id !== from);
  const held = same.find((l) => (next[l.id] ?? 0) > 0);
  if (held) {
    next[held.id] = cap(next[held.id] + units);
    return { qty: next, added, how: "line", lineId: held.id, quantity: next[held.id] };
  }
  const removed = same.find((l) => (next[l.id] ?? 0) === 0);
  if (removed) {
    next[removed.id] = cap(units);
    return { qty: next, added, how: "restored", lineId: removed.id, quantity: next[removed.id] };
  }
  const already = added.find((a) => a.variant_id === pick.variant_id);
  if (already) {
    const quantity = cap(already.quantity + units);
    return {
      qty: next,
      added: added.map((a) => (a === already ? { ...a, quantity } : a)),
      how: "added",
      quantity,
    };
  }
  return {
    qty: next,
    added: [...added, { ...pick, quantity: cap(units) }],
    how: "new",
    quantity: cap(units),
  };
}
