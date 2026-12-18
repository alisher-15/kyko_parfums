// Unit tests of the app's plain logic, run with Node's own test runner (`node --test tests/*.test.mjs`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { hasTitleText, promotionLabel, promotionTitle } from "../src/lib/promotion-title.ts";

test("a dot typed for a finished banner is no title", () => {
  for (const t of [".", " . ", "...", "—", "", "   ", null, undefined, "«»", "!"]) {
    assert.equal(hasTitleText(t), false, String(t));
    assert.equal(promotionTitle(t), "Акция");
    assert.equal(promotionLabel(t), "Акция");
  }
});

test("a title with a letter or a digit is kept, trimmed", () => {
  assert.equal(promotionTitle(" Весна "), "Весна");
  assert.equal(promotionTitle("0-0-24"), "0-0-24");
  assert.equal(promotionTitle("Chanel −20%"), "Chanel −20%");
  assert.equal(promotionLabel("Весна"), "Акция «Весна»");
  assert.equal(hasTitleText("Ü"), true);
});
