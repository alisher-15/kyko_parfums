// The admin's section pickers (lib/section-options.ts): only sections with products, with counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { sectionChoices, showAllLabel, subtreeIds } from "../src/lib/section-options.ts";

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
