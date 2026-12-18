// «Тестеры» and «Распивы» drawn as one row with a switch on the home screen (lib/home-model.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_ORDER, TRYOUTS_KEY, homeBlocks, homePlan } from "../src/lib/home-model.ts";

const blocks = (...keys) => keys.map((key) => ({ key, title: null, subtitle: null }));
const keys = (plan) => plan.map((item) => item.key);

test("with both shown, they become one row where the higher one stood", () => {
  const plan = homePlan(blocks("hits", "testers", "choice", "decants", "brands"));
  assert.deepEqual(keys(plan), ["hits", TRYOUTS_KEY, "choice", "brands"]);
  const row = plan[1];
  assert.equal(row.kind, "tryouts");
  assert.equal(row.testers.key, "testers");
  assert.equal(row.decants.key, "decants");
  assert.equal(row.first, "testers");
});

test("the row opens on the one the owner put higher", () => {
  const plan = homePlan(blocks("decants", "hits", "testers"));
  assert.deepEqual(keys(plan), [TRYOUTS_KEY, "hits"]);
  assert.equal(plan[0].first, "decants");
});

test("the owner's titles go with each half of the row", () => {
  const plan = homePlan([
    { key: "testers", title: "Тестеры недели", subtitle: null },
    { key: "decants", title: null, subtitle: "Попробуйте" },
  ]);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].testers.title, "Тестеры недели");
  assert.equal(plan[0].decants.subtitle, "Попробуйте");
});

test("with only one of them shown, it is drawn alone as before", () => {
  for (const only of ["testers", "decants"]) {
    const plan = homePlan(blocks("hits", only, "brands"));
    assert.deepEqual(keys(plan), ["hits", only, "brands"]);
    assert.ok(plan.every((item) => item.kind === "block"));
    assert.equal(plan[1].block.key, only);
  }
});

test("with neither shown, the other blocks are as given", () => {
  const plan = homePlan(blocks("promotions", "hits", "brands"));
  assert.deepEqual(keys(plan), ["promotions", "hits", "brands"]);
  assert.deepEqual(homePlan([]), []);
});

test("the default home screen (before the shop answers) draws the row once, after «Хиты»", () => {
  const plan = homePlan(homeBlocks(undefined));
  assert.deepEqual(
    keys(plan),
    DEFAULT_ORDER.filter((k) => k !== "decants").map((k) => (k === "testers" ? TRYOUTS_KEY : k)),
  );
});
