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

test("a perfume never gets the «+», whoever looks and whatever the card", () => {
  for (const shopping of [true, false]) {
    for (const offerCard of [true, false]) {
      assert.equal(
        quickAddVariant({ kind: "perfume", single_variant_id: 7 }, shopping, offerCard),
        null,
      );
    }
  }
});

test("an accessory on a tester or decant card, or seen by the staff: no «+»", () => {
  assert.equal(quickAddVariant({ kind: "accessories", single_variant_id: 3 }, true, true), null);
  assert.equal(quickAddVariant({ kind: "accessories", single_variant_id: 3 }, false), null);
  assert.equal(quickAddVariant({ kind: "accessories", single_variant_id: 3 }, true, false), 3);
});
