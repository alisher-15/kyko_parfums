import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_LINE_QTY, pickVolume } from "../src/lib/order-edit.ts";

// 50 ml ×2 (line 1) and 100 ml ×1 (line 2).
const lines = [
  { id: 1, variant_id: 50 },
  { id: 2, variant_id: 100 },
];
const qty = { 1: 2, 2: 1 };

test("swapping onto a volume the order holds moves the units onto its line", () => {
  const r = pickVolume(lines, qty, [], { variant_id: 100, quantity: 2 }, 1);
  assert.equal(r.how, "line");
  assert.deepEqual(r.qty, { 1: 0, 2: 3 });
  assert.deepEqual(r.added, []);
  assert.equal(r.quantity, 3);
});

test("adding a volume the order holds raises its line", () => {
  const r = pickVolume(lines, qty, [], { variant_id: 50, quantity: 1 });
  assert.deepEqual(r.qty, { 1: 3, 2: 1 });
  assert.equal(r.how, "line");
});

test("a removed line comes back instead of a new line", () => {
  const r = pickVolume(lines, { 1: 0, 2: 1 }, [], { variant_id: 50, quantity: 4 });
  assert.equal(r.how, "restored");
  assert.deepEqual(r.qty, { 1: 4, 2: 1 });
  // Swapping 100 ml back to 50 ml after removing the 50 ml line.
  const back = pickVolume(lines, { 1: 0, 2: 1 }, [], { variant_id: 50, quantity: 1 }, 2);
  assert.deepEqual(back.qty, { 1: 1, 2: 0 });
});

test("a new volume is added once, then raised", () => {
  const first = pickVolume(lines, qty, [], { variant_id: 30, quantity: 2, name: "x" }, 1);
  assert.equal(first.how, "new");
  assert.deepEqual(first.qty, { 1: 0, 2: 1 });
  assert.deepEqual(first.added, [{ variant_id: 30, quantity: 2, name: "x" }]);
  const again = pickVolume(lines, first.qty, first.added, {
    variant_id: 30,
    quantity: 1,
    name: "x",
  });
  assert.equal(again.how, "added");
  assert.deepEqual(again.added, [{ variant_id: 30, quantity: 3, name: "x" }]);
});

test("the same volume is nothing to do, and a line never passes the cap", () => {
  const same = pickVolume(lines, qty, [], { variant_id: 50, quantity: 2 }, 1);
  assert.equal(same.how, "same");
  assert.equal(same.qty, qty);
  const big = pickVolume(lines, { 1: 2, 2: MAX_LINE_QTY }, [], { variant_id: 100, quantity: 2 }, 1);
  assert.equal(big.qty[2], MAX_LINE_QTY);
});
