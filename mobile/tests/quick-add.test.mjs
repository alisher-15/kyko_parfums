import assert from "node:assert/strict";
import { test } from "node:test";
import { quickAddVariant } from "../src/lib/quick-add.ts";

test("a one-variant bag or cosmetic gets the «+» for shoppers", () => {
  assert.equal(quickAddVariant({ kind: "accessories", single_variant_id: 7 }, true), 7);
  assert.equal(quickAddVariant({ kind: "cosmetics", single_variant_id: 9 }, true), 9);
});

test("perfumes open their page: the volume is chosen there", () => {
  assert.equal(quickAddVariant({ kind: "perfume", single_variant_id: 7 }, true), null);
});

test("no single variant, staff, or a tester/decant card: no «+»", () => {
  assert.equal(quickAddVariant({ kind: "cosmetics", single_variant_id: null }, true), null);
  assert.equal(quickAddVariant({ kind: "cosmetics" }, true), null);
  assert.equal(quickAddVariant({ kind: "cosmetics", single_variant_id: 9 }, false), null);
  assert.equal(quickAddVariant({ kind: "cosmetics", single_variant_id: 9 }, true, true), null);
});
