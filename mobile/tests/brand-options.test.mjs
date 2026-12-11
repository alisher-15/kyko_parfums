// The admin products list's «Бренд» filter (lib/brand-options.ts) and what a ChipPicker shows
// (lib/chip-picker.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { brandChoices } from "../src/lib/brand-options.ts";
import { pickerShown } from "../src/lib/chip-picker.ts";

const brands = [
  { id: 1, name: "Amouage", product_count: 0 },
  { id: 2, name: "Chanel", product_count: 42 },
  { id: 3, name: "Dior", product_count: 42 },
  { id: 4, name: "Byredo", product_count: 3 },
  { id: 5, name: "Zara", product_count: 120 },
];

test("only brands with products, the most first, with counts", () => {
  const options = brandChoices(brands);
  assert.deepEqual(
    options.map((o) => o.label),
    ["Zara · 120", "Chanel · 42", "Dior · 42", "Byredo · 3"],
  );
  assert.deepEqual(options[1], { value: "2", label: "Chanel · 42", search: "Chanel", count: 42 });
});

test("the chosen brand stays even with no products", () => {
  const options = brandChoices(brands, { selected: 1 });
  assert.equal(options.at(-1)?.label, "Amouage");
});

test("an older server without counts keeps every brand", () => {
  const options = brandChoices([{ id: 7, name: "Kilian" }]);
  assert.deepEqual(options, [{ value: "7", label: "Kilian", search: "Kilian", count: 0 }]);
});

const many = Array.from({ length: 30 }, (_, i) => ({
  value: String(i + 1),
  label: `Бренд ${i + 1} · ${100 - i}`,
  search: `Бренд ${i + 1}`,
}));

test("the first matches only, the rest counted", () => {
  const { shown, matching, hidden } = pickerShown(many, { limit: 10 });
  assert.equal(shown.length, 10);
  assert.equal(matching, 30);
  assert.equal(hidden, 20);
});

test("the search looks in the name, not the count", () => {
  const { shown } = pickerShown(many, { query: "  бренд 2", limit: 10 });
  assert.deepEqual(
    shown.map((o) => o.value),
    ["2", "20", "21", "22", "23", "24", "25", "26", "27", "28"],
  );
  // «99» is only in a count.
  assert.equal(pickerShown(many, { query: "99", limit: 10 }).matching, 0);
});

test("the chosen option is always in sight, in front", () => {
  const { shown } = pickerShown(many, { selected: "25", limit: 10 });
  assert.equal(shown[0].value, "25");
  assert.equal(shown.length, 11);
  // It is shown, so «Ещё N» doesn't count it: 30 − 10 shown − the chosen one.
  assert.equal(pickerShown(many, { selected: "25", limit: 10 }).hidden, 19);
  // Chosen but not matching the search: the matches left out are as before.
  assert.equal(pickerShown(many, { query: "Бренд 1", selected: "30", limit: 5 }).hidden, 6);
  const found = pickerShown(many, { query: "Бренд 1", selected: "30", limit: 10 });
  assert.equal(found.shown[0].value, "30");
  // Already among the first: not twice.
  const first = pickerShown(many, { selected: "3", limit: 10 });
  assert.equal(first.shown.filter((o) => o.value === "3").length, 1);
});

test("an option without `search` is searched by its label", () => {
  const { shown } = pickerShown(
    [
      { value: 1, label: "Мужской" },
      { value: 2, label: "Женский" },
    ],
    { query: "жен", limit: 10 },
  );
  assert.deepEqual(
    shown.map((o) => o.value),
    [2],
  );
});
