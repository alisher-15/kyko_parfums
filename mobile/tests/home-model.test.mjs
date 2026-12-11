// The home screen's blocks from GET /api/home, and the admin's «Главная страница» (lib/home-model.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_ORDER,
  dateProblem,
  homeBlockName,
  homeBlocks,
  moveRow,
  toDrafts,
  toPutBody,
} from "../src/lib/home-model.ts";

test("the default order is today's home screen", () => {
  assert.deepEqual(DEFAULT_ORDER, [
    "promotions",
    "trust",
    "start",
    "hits",
    "testers",
    "decants",
    "choice",
    "budget",
    "consult",
    "recent",
    "brands",
  ]);
});

test("without an answer (on its way or failed) every block is drawn in the default order with its own wording", () => {
  const blocks = homeBlocks(undefined);
  assert.deepEqual(
    blocks.map((b) => b.key),
    DEFAULT_ORDER,
  );
  assert.ok(blocks.every((b) => b.title === null && b.subtitle === null));
});

test("the shop's order and wording are kept; unknown and repeated keys are skipped", () => {
  const blocks = homeBlocks({
    blocks: [
      { key: "hits", title: "  Бестселлеры ", subtitle: "" },
      { key: "stories", title: "Новый блок", subtitle: null },
      { key: "trust", title: null, subtitle: null },
      { key: "hits", title: "Ещё раз", subtitle: null },
      { key: "brands" },
    ],
  });
  assert.deepEqual(blocks, [
    { key: "hits", title: "Бестселлеры", subtitle: null },
    { key: "trust", title: null, subtitle: null },
    { key: "brands", title: null, subtitle: null },
  ]);
});

test("an empty list means the owner hid every block", () => {
  assert.deepEqual(homeBlocks({ blocks: [] }), []);
});

test("a malformed answer counts as none: the default order", () => {
  assert.deepEqual(
    homeBlocks({}).map((b) => b.key),
    DEFAULT_ORDER,
  );
});

test("both admins name a block by its default heading, the WhatsApp advice with a note", () => {
  assert.equal(homeBlockName("hits", "Хиты продаж"), "Хиты продаж");
  assert.equal(
    homeBlockName("consult", "Не знаете, что выбрать?"),
    "Не знаете, что выбрать? (WhatsApp)",
  );
  assert.equal(homeBlockName("stories", null), "stories");
  assert.equal(homeBlockName("brands", "  "), "brands");
});

const row = (key, position, extra = {}) => ({
  key,
  position,
  hidden: false,
  title: null,
  subtitle: null,
  starts_on: null,
  ends_on: null,
  audience: "all",
  default_title: key,
  default_subtitle: null,
  titled: true,
  ...extra,
});

test("the form takes the rows in position order, with empty texts for none", () => {
  const drafts = toDrafts([row("b", 1, { title: "Бэ" }), row("a", 0, { starts_on: "2026-12-01" })]);
  assert.deepEqual(
    drafts.map((d) => [d.key, d.title, d.starts_on]),
    [
      ["a", "", "2026-12-01"],
      ["b", "Бэ", ""],
    ],
  );
});

test("a row moves one place and stays at the ends", () => {
  const list = ["a", "b", "c"];
  assert.deepEqual(moveRow(list, 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveRow(list, 2, -1), ["a", "c", "b"]);
  assert.equal(moveRow(list, 0, -1), list);
  assert.equal(moveRow(list, 2, 1), list);
  assert.deepEqual(list, ["a", "b", "c"]);
});

test("dates must be written as 2026-11-30 and the start can't follow the end", () => {
  assert.equal(dateProblem({ starts_on: "", ends_on: "" }), null);
  assert.equal(dateProblem({ starts_on: "2026-12-01", ends_on: "2026-12-01" }), null);
  assert.equal(
    dateProblem({ starts_on: "2026-12-1", ends_on: "" }),
    "Дата пишется так: 2026-11-30.",
  );
  assert.equal(
    dateProblem({ starts_on: "2026-12-10", ends_on: "2026-12-01" }),
    "Начало позже конца.",
  );
});

test("the PUT body lists every block in the new order, empty texts as null", () => {
  const drafts = toDrafts([
    row("promotions", 0, { titled: false, title: "Нельзя", subtitle: "Тоже" }),
    row("hits", 1, { title: "  Хиты  ", subtitle: " ", hidden: true, audience: "wholesale" }),
  ]);
  assert.deepEqual(toPutBody(moveRow(drafts, 1, -1)), {
    blocks: [
      {
        key: "hits",
        hidden: true,
        title: "Хиты",
        subtitle: null,
        starts_on: null,
        ends_on: null,
        audience: "wholesale",
      },
      {
        key: "promotions",
        hidden: false,
        title: null,
        subtitle: null,
        starts_on: null,
        ends_on: null,
        audience: "all",
      },
    ],
  });
});
