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

test("the shop's answer: owner titles go with the row, «Распивы» above «Тестеры» opens it", () => {
  const plan = homePlan(
    homeBlocks({
      blocks: [
        { key: "promotions" },
        { key: "decants", title: "  Распивы недели ", subtitle: "   " },
        { key: "hits", title: null },
        { key: "testers", title: "Тестеры", subtitle: "Скидка до 40%" },
      ],
    }),
  );
  assert.deepEqual(keys(plan), ["promotions", TRYOUTS_KEY, "hits"]);
  const row = plan[1];
  assert.equal(row.first, "decants");
  assert.equal(row.decants.title, "Распивы недели");
  assert.equal(row.decants.subtitle, null);
  assert.equal(row.testers.title, "Тестеры");
  assert.equal(row.testers.subtitle, "Скидка до 40%");
});

test("a block hidden today is absent from the answer: the other tryout keeps its title alone", () => {
  const plan = homePlan(
    homeBlocks({ blocks: [{ key: "hits" }, { key: "decants", title: "Распивы" }] }),
  );
  assert.deepEqual(keys(plan), ["hits", "decants"]);
  assert.equal(plan[1].kind, "block");
  assert.equal(plan[1].block.title, "Распивы");
});

test("a repeated or unknown key does not draw the row twice", () => {
  const plan = homePlan(
    homeBlocks({
      blocks: [
        { key: "testers" },
        { key: "stories" },
        { key: "testers", title: "Второй раз" },
        { key: "decants" },
      ],
    }),
  );
  assert.deepEqual(keys(plan), [TRYOUTS_KEY]);
  assert.equal(plan[0].testers.title, null);
  // Even given twice directly (homePlan alone does not dedupe), the row is placed once.
  assert.deepEqual(keys(homePlan(blocks("testers", "decants", "testers"))), [TRYOUTS_KEY]);
});

test("the row at either end of the list, and the halves are the very blocks given", () => {
  const given = [
    { key: "hits", extra: 1 },
    { key: "testers", extra: 2 },
    { key: "decants", extra: 3 },
  ];
  const plan = homePlan(given);
  assert.deepEqual(keys(plan), ["hits", TRYOUTS_KEY]);
  assert.equal(plan[0].block, given[0]);
  assert.equal(plan[1].testers, given[1]);
  assert.equal(plan[1].decants, given[2]);
  assert.deepEqual(keys(homePlan(blocks("decants", "testers", "brands"))), [TRYOUTS_KEY, "brands"]);
});
