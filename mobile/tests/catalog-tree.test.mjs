// The «Каталог» tab's sections (lib/catalog-tree.ts): what leads, what is folded, what is left out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COUNTED, buildTree, countQuery, genderTiles } from "../src/lib/catalog-tree.ts";

const node = (id, name, parent_id = null, kind = "perfume", product_count = 5) => ({
  id,
  parent_id,
  name,
  kind,
  product_count,
});

// Today's shop: perfume with no groups, and four small sections.
const SHOP = [
  node(1, "Парфюмерия", null, "perfume", 1260),
  node(2, "Наборы", null, "cosmetics", 1),
  node(3, "Аксессуары", null, "accessories", 2),
  node(4, "Косметички", null, "accessories", 2),
];
const COUNTS = {
  female: 409,
  male: 261,
  unisex: 590,
  top: 375,
  tester: 40,
  decant: 10,
  all: 1265,
};

test("a count is the same request as the home screen's tile", () => {
  assert.deepEqual(countQuery({ tester: "true" }), {
    tester: "true",
    sort: "popular",
    page_size: 1,
  });
  assert.deepEqual(
    COUNTED.map((e) => e.key),
    ["female", "male", "unisex", "top", "tester", "decant", "all"],
  );
});

test("the gender tiles with nothing in them are left out", () => {
  assert.deepEqual(
    genderTiles({ ...COUNTS, male: 0, unisex: null }).map((e) => e.key),
    ["female"],
  );
});

test("the perfume block leads with its section, the filters, then its groups", () => {
  const tree = buildTree([...SHOP, node(5, "Арабская", 1, "perfume", 30)], COUNTS);
  assert.equal(tree.perfumeTitle, "Парфюмерия");
  assert.deepEqual(
    tree.perfume.map((r) => [r.title, r.count]),
    [
      ["Все ароматы", 1260],
      ["Ниша и люкс", 375],
      ["Тестеры", 40],
      ["Распивы", 10],
      ["Арабская", 30],
    ],
  );
  assert.deepEqual(tree.perfume[0].target, {
    kind: "products",
    title: "Парфюмерия",
    params: { category_id: 1 },
  });
  assert.equal(tree.perfume[2].note, "дешевле флакона");
  assert.deepEqual(tree.perfume[4].target, { kind: "node", id: 5, name: "Арабская" });
  assert.equal(tree.total, 1265);
});

test("an empty filter is hidden; one whose count failed is still offered", () => {
  const tree = buildTree(SHOP, { ...COUNTS, decant: 0, tester: null });
  assert.deepEqual(
    tree.perfume.map((r) => [r.title, r.count]),
    [
      ["Все ароматы", 1260],
      ["Ниша и люкс", 375],
      ["Тестеры", null],
    ],
  );
});

test("the other sections are rows: with groups they unfold, without they open at once", () => {
  const tree = buildTree(
    [
      ...SHOP,
      node(6, "Макияж", null, "cosmetics", 12),
      node(7, "Губы", 6, "cosmetics", 7),
      node(8, "Глаза", 6, "cosmetics", 5),
    ],
    COUNTS,
  );
  assert.deepEqual(
    tree.sections.map((s) => [s.name, s.count, s.rows.length]),
    [
      ["Наборы", 1, 0],
      ["Аксессуары", 2, 0],
      ["Косметички", 2, 0],
      ["Макияж", 12, 3],
    ],
  );
  const makeup = tree.sections[3];
  assert.deepEqual(
    makeup.rows.map((r) => [r.title, r.count]),
    [
      ["Все товары раздела", 12],
      ["Губы", 7],
      ["Глаза", 5],
    ],
  );
  assert.deepEqual(makeup.rows[0].target, {
    kind: "products",
    title: "Макияж",
    params: { category_id: 6 },
  });
});

test("without a perfume section «Все ароматы» is the whole catalog", () => {
  const tree = buildTree([node(2, "Наборы", null, "cosmetics", 1)], COUNTS);
  assert.equal(tree.perfumeTitle, "Парфюмерия");
  assert.deepEqual(tree.perfume[0], {
    key: "all-perfume",
    title: "Все ароматы",
    count: 1265,
    target: { kind: "products", title: "Все ароматы", params: {} },
  });
  assert.equal(tree.sections.length, 1);
});

test("without the sections (an error) the perfume entries are still there", () => {
  const tree = buildTree([], COUNTS);
  assert.deepEqual(
    tree.perfume.map((r) => r.title),
    ["Все ароматы", "Ниша и люкс", "Тестеры", "Распивы"],
  );
  assert.deepEqual(tree.sections, []);
});
