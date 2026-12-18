// The admin's section pickers (lib/section-options.ts): only sections with products, with counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  moveQuestion,
  sectionCascade,
  sectionChoices,
  showAllLabel,
  subtreeIds,
} from "../src/lib/section-options.ts";

const node = (id, name, product_count, parent_id = null) => ({
  id,
  name,
  product_count,
  parent_id,
});

// Today's shop: perfume with its products, a few small sections, the rest empty.
const TREE = [
  node(1, "Парфюмерия", 1635),
  node(2, "Наборы", 1),
  node(3, "Макияж", 0),
  node(4, "Губы", 0, 3),
  node(5, "Глаза", 0, 3),
  node(6, "Уход за телом", 2),
  node(7, "Для рук", 2, 6),
  node(8, "Для душа", 0, 6),
];

test("only the nodes with products, as paths with counts, in tree order", () => {
  const { options, hidden } = sectionChoices(TREE);
  assert.deepEqual(
    options.map((o) => o.label),
    ["Парфюмерия · 1635", "Наборы · 1", "Уход за телом · 2", "Уход за телом / Для рук · 2"],
  );
  assert.deepEqual(
    options.map((o) => o.depth),
    [0, 0, 0, 1],
  );
  assert.equal(hidden, 4);
});

test("«Показать все разделы» adds the empty ones, without a count", () => {
  const { options, hidden } = sectionChoices(TREE, { showAll: true });
  assert.equal(options.length, TREE.length);
  assert.equal(hidden, 0);
  assert.equal(options.find((o) => o.id === 4).label, "Макияж / Губы");
});

test("the chosen section is shown even when it is empty", () => {
  const { options, hidden } = sectionChoices(TREE, { selected: 5 });
  assert.ok(options.some((o) => o.id === 5 && o.label === "Макияж / Глаза"));
  assert.equal(hidden, 3);
});

test("the toggle's words agree with the number", () => {
  assert.equal(showAllLabel(19), "Показать все разделы (19 пустых)");
  assert.equal(showAllLabel(21), "Показать все разделы (21 пустой)");
  assert.equal(showAllLabel(11), "Показать все разделы (11 пустых)");
  assert.equal(showAllLabel(2), "Показать все разделы (2 пустых)");
});

test("a node's subtree: itself and every group below, whatever the order", () => {
  assert.deepEqual([...subtreeIds(TREE, 3)].sort(), [3, 4, 5]);
  assert.deepEqual([...subtreeIds(TREE, 2)], [2]);
  const shuffled = [node(9, "Вид", 0, 4), ...TREE];
  assert.deepEqual([...subtreeIds(shuffled, 3)].sort(), [3, 4, 5, 9]);
});

test("an option's path is what a search looks in, never the count", () => {
  const { options } = sectionChoices(TREE);
  assert.equal(options[3].path, "Уход за телом / Для рук");
});

test("the product card's cascade: non-empty nodes per level, the product's own node always", () => {
  // No section yet: the sections with products only.
  const [top, ...rest] = sectionCascade(TREE);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    top.options.map((o) => o.label),
    ["Парфюмерия · 1635", "Наборы · 1", "Уход за телом · 2"],
  );
  assert.equal(top.hidden, 1);
  // In «Уход за телом / Для рук»: its section's groups, the empty one left out.
  const levels = sectionCascade(TREE, { value: 7 });
  assert.deepEqual(
    levels.map((l) => [l.parentId, l.selected, l.options.map((o) => o.name), l.hidden]),
    [
      [null, 6, ["Парфюмерия", "Наборы", "Уход за телом"], 1],
      [6, 7, ["Для рук"], 1],
    ],
  );
  // A product in an empty group: its section and group are listed, even empty.
  const lips = sectionCascade(TREE, { value: 4 });
  assert.deepEqual(
    lips.map((l) => l.options.map((o) => o.name)),
    [["Парфюмерия", "Наборы", "Макияж", "Уход за телом"], ["Губы"]],
  );
  assert.equal(lips[1].hidden, 1);
  // «Показать все разделы» for one level shows its empty nodes, without counts.
  const all = sectionCascade(TREE, { value: 3, showEmpty: [3] });
  assert.deepEqual(
    all[1].options.map((o) => o.label),
    ["Губы", "Глаза"],
  );
  // A section without groups has no second level.
  assert.equal(sectionCascade(TREE, { value: 1 }).length, 1);
});

test("the move question: the path without the count, a warning when the kind changes", () => {
  const tree = [
    { ...node(1, "Парфюмерия", 900), kind: "perfume" },
    { ...node(2, "Для неё", 409, 1), kind: "perfume" },
    { ...node(3, "Макияж", 5), kind: "cosmetics" },
    { ...node(4, "Губы", 5, 3), kind: "cosmetics" },
    { ...node(5, "Наборы", 0), kind: "perfume" },
  ];
  const label = (k) => ({ perfume: "Парфюмерия", cosmetics: "Косметика" })[k];
  assert.equal(
    moveQuestion(tree, { from: 5, to: 2, count: 1, kindLabel: label }),
    "Перенести 1 товар из «Наборы» в «Парфюмерия / Для неё»?",
  );
  const q = moveQuestion(tree, { from: 4, to: 2, count: 5, kindLabel: label });
  assert.ok(q.startsWith("Перенести 5 товаров из «Макияж / Губы» в «Парфюмерия / Для неё»?"));
  assert.match(q, /станут «Парфюмерия»/);
  assert.doesNotMatch(q, /·/);
});
