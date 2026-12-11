import assert from "node:assert/strict";
import { test } from "node:test";
import { changeDue, parseAmount } from "../src/lib/till.ts";

test("amounts are read with spaces and a comma", () => {
  assert.equal(parseAmount("10 000"), 10000);
  assert.equal(parseAmount("10 000,5"), 10000.5);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount("abc"), null);
  assert.equal(parseAmount("-5"), null);
});

test("change and what's missing", () => {
  assert.deepEqual(changeDue(7300, "10000"), { change: 2700 });
  assert.deepEqual(changeDue(7300, "7300"), { change: 0 });
  assert.deepEqual(changeDue(7300, "5000"), { short: 2300 });
  assert.equal(changeDue(7300, " "), null);
});
