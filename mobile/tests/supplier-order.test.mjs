// «Заказ поставщику» as the owner edits it (lib/supplier-order.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { orderItems, orderTotals, startPicks } from "../src/lib/supplier-order.ts";

const line = (variant_id, quantity, price) => ({
  variant_id,
  product_id: variant_id,
  label: `V${variant_id}`,
  sku: null,
  barcode: null,
  stock: 1,
  quantity,
  price,
  line: null,
});

const order = {
  supplier_id: 1,
  supplier: "Канат",
  is_main: true,
  target: 5,
  lines: [line(1, 2, 1000), line(2, 4, 2500)],
  no_price: [line(3, 1, null)],
  elsewhere: [],
};
const all = [...order.lines, ...order.no_price];

test("the supplier's lines start ticked with the suggested quantity, unpriced ones unticked", () => {
  const picks = startPicks(order);
  assert.deepEqual(picks[1], { on: true, quantity: "2" });
  assert.deepEqual(picks[3], { on: false, quantity: "1" });
  assert.deepEqual(orderItems(picks, all), [
    { variant_id: 1, quantity: 2 },
    { variant_id: 2, quantity: 4 },
  ]);
  assert.deepEqual(orderTotals(picks, all), { lines: 2, quantity: 6, sum: 12000, unpriced: 0 });
});

test("unticked lines and empty quantities stay out; an unpriced line is counted apart", () => {
  const picks = startPicks(order);
  picks[1] = { on: false, quantity: "2" };
  picks[2] = { on: true, quantity: "" };
  picks[3] = { on: true, quantity: "3" };
  assert.deepEqual(orderItems(picks, all), [{ variant_id: 3, quantity: 3 }]);
  assert.deepEqual(orderTotals(picks, all), { lines: 1, quantity: 3, sum: 0, unpriced: 1 });
});

test("a typed quantity is a whole number up to 100 000", () => {
  const picks = startPicks(order);
  picks[1] = { on: true, quantity: "2.7" };
  picks[2] = { on: true, quantity: "999999" };
  assert.deepEqual(orderItems(picks, all), [
    { variant_id: 1, quantity: 2 },
    { variant_id: 2, quantity: 100000 },
  ]);
});
