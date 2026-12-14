// «Новый заказ» (src/lib/new-order.ts), as the site's /admin/orders/new keeps its lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addLine, buyerReady, lineQuantity, shortOf } from "../src/lib/new-order.ts";
import { MAX_LINE_QTY } from "../src/lib/order-edit.ts";

const a = { variant_id: 1 };
const b = { variant_id: 2 };

test("a volume picked again goes onto its line, a new one becomes a line of 1", () => {
  let lines = addLine([], a, MAX_LINE_QTY);
  assert.deepEqual(lines, [{ item: a, quantity: 1 }]);
  lines = addLine(lines, b, MAX_LINE_QTY);
  lines = addLine(lines, a, MAX_LINE_QTY);
  assert.deepEqual(lines, [
    { item: a, quantity: 2 },
    { item: b, quantity: 1 },
  ]);
});

test("a line never holds more than the panels allow", () => {
  const full = [{ item: a, quantity: MAX_LINE_QTY }];
  assert.equal(addLine(full, a, MAX_LINE_QTY)[0].quantity, MAX_LINE_QTY);
  assert.equal(lineQuantity(MAX_LINE_QTY + 5, MAX_LINE_QTY), MAX_LINE_QTY);
  assert.equal(lineQuantity(0, MAX_LINE_QTY), 1);
  assert.equal(lineQuantity(3, MAX_LINE_QTY), 3);
});

test("what the shop lacks is a backorder, a minus counts as nothing in stock", () => {
  assert.equal(shortOf(3, 5), 0);
  assert.equal(shortOf(3, 1), 2);
  assert.equal(shortOf(2, -4), 2);
});

test("a guest needs a name and the whole phone; a customer from the base needs nothing", () => {
  assert.equal(buyerReady(true, "", ""), true);
  assert.equal(buyerReady(false, "Айгерим", "+7 701 234 56 78"), true);
  assert.equal(buyerReady(false, "Айгерим", "+7 701 234"), false);
  assert.equal(buyerReady(false, " ", "+7 701 234 56 78"), false);
});
