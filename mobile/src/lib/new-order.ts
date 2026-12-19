/**
 * «Новый заказ» (the site's /admin/orders/new): plain logic of the form, tested in
 * tests/new-order.test.mjs. The server prices and stocks the order as the customer's own
 * checkout would (POST /admin/orders/quote, POST /admin/orders); this file only keeps the lines.
 * `max` is the most a line holds (MAX_LINE_QTY of lib/order-edit.ts, passed in: node's test runner
 * loads only type imports between these files).
 */
import type { TakenVia } from "./admin-types";

/** Where the order was taken, in the order of the chips. */
export const TAKEN_VIA: TakenVia[] = ["whatsapp", "instagram", "phone", "other"];

export interface NewOrderLine<T extends { variant_id: number }> {
  item: T;
  quantity: number;
}

/** A picked volume: one more on its line, or a new line of 1. One line per volume, as at checkout. */
export function addLine<T extends { variant_id: number }>(
  lines: NewOrderLine<T>[],
  item: T,
  max: number,
): NewOrderLine<T>[] {
  return lines.some((l) => l.item.variant_id === item.variant_id)
    ? lines.map((l) =>
        l.item.variant_id === item.variant_id
          ? { ...l, quantity: Math.min(l.quantity + 1, max) }
          : l,
      )
    : [...lines, { item, quantity: 1 }];
}

/** A line's quantity as typed or stepped: 1 to `max`. */
export function lineQuantity(n: number, max: number): number {
  return Math.max(1, Math.min(Math.floor(n) || 1, max));
}

/** Units the shop doesn't have: they go into a backorder, as at checkout (a minus is ordinary). */
export function shortOf(quantity: number, stock: number): number {
  return Math.max(quantity - Math.max(stock, 0), 0);
}

/** A buyer to send: a customer from the base, or a guest's name and whole phone (10+ digits). */
export function buyerReady(hasCustomer: boolean, name: string, phone: string): boolean {
  return hasCustomer || (name.trim() !== "" && phone.replace(/\D/g, "").length >= 10);
}
