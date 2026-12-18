// «Группа ароматов» in the catalog's filters (lib/group-filter.ts): the commonest first, eight
// until «Ещё».
import assert from "node:assert/strict";
import { test } from "node:test";
import { GROUPS_SHOWN, groupChoices } from "../src/lib/group-filter.ts";

const counts = Array.from({ length: 12 }, (_, i) => ({ name: `Группа ${i + 1}`, count: 100 - i }));

test("the commonest eight, the rest behind «Ещё»", () => {
  const { shown, more } = groupChoices({ categories: [], category_counts: counts });
  assert.equal(shown.length, GROUPS_SHOWN);
  assert.deepEqual(shown[0], { name: "Группа 1", count: 100 });
  assert.equal(more, 4);
});

test("a chosen group past the eighth stays in sight", () => {
  const { shown, more } = groupChoices(
    { categories: [], category_counts: counts },
    { selected: ["Группа 11"] },
  );
  assert.ok(shown.some((g) => g.name === "Группа 11"));
  assert.equal(more, 3);
});

test("«Ещё» shows them all", () => {
  const { shown, more } = groupChoices(
    { categories: [], category_counts: counts },
    { showAll: true },
  );
  assert.equal(shown.length, 12);
  assert.equal(more, 0);
});

test("an older server's names, without counts", () => {
  const { shown, more } = groupChoices({ categories: ["Древесные", "Цветочные"] });
  assert.deepEqual(shown, [
    { name: "Древесные", count: 0 },
    { name: "Цветочные", count: 0 },
  ]);
  assert.equal(more, 0);
});
