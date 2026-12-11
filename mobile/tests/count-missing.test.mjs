// «Что не отсканировано» (lib/count-missing.ts): sections named with their parents.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sectionPaths } from "../src/lib/count-missing.ts";

test("two subsections of one name are told apart by their parents", () => {
  const sections = [
    { id: 1, name: "Женское", parent_id: null },
    { id: 2, name: "Мужское", parent_id: null },
    { id: 3, name: "Тестеры", parent_id: 1 },
    { id: 4, name: "Тестеры", parent_id: 2 },
    { id: 5, name: "Мини", parent_id: 3 },
  ];
  const path = sectionPaths(sections);
  assert.deepEqual(sections.map(path), [
    "Женское",
    "Мужское",
    "Женское › Тестеры",
    "Мужское › Тестеры",
    "Женское › Тестеры › Мини",
  ]);
});

test("a parent not in the list leaves the name as it is", () => {
  const path = sectionPaths([{ id: 7, name: "Уход", parent_id: 99 }]);
  assert.equal(path({ id: 7, name: "Уход", parent_id: 99 }), "Уход");
});
