// The products tools of the admin (lib/decant-prices.ts, lib/product-admin.ts): decant and tester
// prices from the bottle, the list's filter chips and the owner's cost, «Создать похожий».
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DECANT_BULK_CHUNK,
  bottleFor,
  chunks,
  decantPrice,
  hasTester,
  parseNumber,
  roundUpPrice,
  suggestedPerMl,
  testerPrice,
} from "../src/lib/decant-prices.ts";
import {
  EMPTY_FILTERS,
  MAX_PICK,
  bulkQuestion,
  costOf,
  filterChips,
  filtersQuery,
  firstVolumeProblem,
  likeFields,
  markupLabel,
  pickAll,
  pickOne,
  withoutFilter,
} from "../src/lib/product-admin.ts";

const v = (extra) => ({
  volume_ml: 100,
  option: "",
  is_tester: false,
  is_decant: false,
  retail_price: 40000,
  ...extra,
});

test("prices round up like the shop's: to 10 ₸ under 5 000 ₸, else to 100 ₸", () => {
  assert.equal(roundUpPrice(1234), 1240);
  assert.equal(roundUpPrice(1240), 1240);
  assert.equal(roundUpPrice(4999.4), 5000);
  assert.equal(roundUpPrice(6170), 6200);
  assert.equal(roundUpPrice(6200), 6200);
});

test("the bottle is the largest priced one, never a tester or a decant", () => {
  const variants = [
    v({ volume_ml: 50, retail_price: 25000 }),
    v({ volume_ml: 100, retail_price: 40000 }),
    v({ volume_ml: 200, is_tester: true, retail_price: 50000 }),
    v({ volume_ml: 10, is_decant: true, retail_price: 0 }),
    v({ volume_ml: 150, retail_price: 0 }),
  ];
  assert.equal(bottleFor(variants).volume_ml, 100);
  assert.equal(bottleFor([v({ is_decant: true })]), null);
  // A hidden bottle's old price is never the decants' source (the server's bottle_of).
  assert.equal(
    bottleFor([...variants, v({ volume_ml: 200, retail_price: 90000, is_active: false })])
      .volume_ml,
    100,
  );
});

test("decants: «₸ за мл» from the bottle × the multiplier, each size rounded up", () => {
  const bottle = v({ volume_ml: 100, retail_price: 40000 });
  assert.equal(suggestedPerMl(bottle, 1.5), 600);
  assert.deepEqual(
    [3, 5, 10].map((ml) => decantPrice(600, ml)),
    [1800, 3000, 6000],
  );
  // 900 ₸ a ml × 1.5 is 1 350, not 1 351 by a float's last digit.
  assert.equal(suggestedPerMl(v({ volume_ml: 10, retail_price: 9000 }), 1.5), 1350);
  assert.equal(suggestedPerMl(null, 1.5), null);
  assert.equal(suggestedPerMl(bottle, 0), null);
});

test("a tester: the bottle's prices less the discount, rounded up; no price stays none", () => {
  assert.equal(testerPrice(40000, 10), 36000);
  assert.equal(testerPrice(35000, 10), 31500);
  assert.equal(testerPrice(4990, 10), 4500);
  assert.equal(testerPrice(null, 10), null);
  const bottle = v({});
  assert.equal(hasTester([bottle], bottle), false);
  assert.equal(hasTester([bottle, v({ is_tester: true })], bottle), true);
  assert.equal(hasTester([bottle, v({ is_tester: true, volume_ml: 50 })], bottle), false);
  assert.equal(parseNumber("1,5"), 1.5);
  assert.ok(Number.isNaN(parseNumber("abc")));
});

test("filter chips: one per applied filter, × takes it away; the sort has none", () => {
  const f = { ...EMPTY_FILTERS, brand_id: "7", not_sold: true, gender: "male", sort: "new" };
  assert.deepEqual(
    filterChips(f, { brand: "Amouage" }).map((c) => c.label),
    ["Amouage", "Мужской", "Не продаётся на сайте"],
  );
  const less = withoutFilter(f, "not_sold");
  assert.equal(less.not_sold, false);
  assert.equal(less.brand_id, "7");
  assert.deepEqual(
    filterChips({ ...EMPTY_FILTERS, category_id: "0" }).map((c) => c.label),
    ["Без раздела"],
  );
  assert.equal(filtersQuery(f).sort, "new");
  assert.equal("sort" in filtersQuery(EMPTY_FILTERS), false);
});

test("the owner's cost and markup of a volume", () => {
  assert.deepEqual(costOf({ cost_price: 20000, retail_price: 45000 }), {
    cost: 20000,
    markup: 125,
  });
  assert.deepEqual(costOf({ cost_price: 30000, retail_price: 0 }), { cost: 30000, markup: null });
  assert.equal(costOf({ cost_price: null, retail_price: 45000 }), null);
});

test("«Создать похожий» copies all but the name and the volumes", () => {
  const like = likeFields({
    id: 1,
    brand_id: 3,
    brand: { id: 3, name: "Amouage" },
    category_id: 9,
    name: "Interlude",
    type: "EDP",
    category: "Восточные",
    gender: "male",
    longevity: "10 часов",
    top_notes: "бергамот",
    mid_notes: null,
    base_notes: "ладан",
    description: "Дым",
    variants: [{ id: 5 }],
  });
  assert.equal(like.brand_id, 3);
  assert.equal(like.category_id, 9);
  assert.equal(like.mid_notes, "");
  assert.equal("name" in like, false);
  assert.equal("variants" in like, false);
});

test("bulk choice: at most MAX_PICK products, «Выбрать все» takes the first of them", () => {
  const many = Array.from({ length: MAX_PICK + 20 }, (_, i) => i + 1);
  const { picked, cut } = pickAll(many);
  assert.equal(picked.size, MAX_PICK);
  assert.equal(cut, true);
  assert.equal(pickOne(picked, 9999), null);
  assert.equal(pickOne(picked, 1), picked);
  assert.deepEqual([...pickOne(new Set([1]), 2)], [1, 2]);
  assert.equal(pickAll([1, 2]).cut, false);
});

test("bulk questions name what is set, the same as the site's", () => {
  assert.equal(bulkQuestion("show", 3), "Показать на сайте 3 товар(ов)?");
  assert.equal(
    bulkQuestion("category", 2, "Парфюмерия / Нишевая"),
    "Перенести 2 товар(ов) в раздел «Парфюмерия / Нишевая»?",
  );
  assert.equal(
    bulkQuestion("gender", 1, "Мужской"),
    "Поставить «Для кого: Мужской» у 1 товар(ов)?",
  );
  assert.equal(bulkQuestion("gender", 1, null), "Убрать «Для кого» у 1 товар(ов)?");
  assert.equal(bulkQuestion("is_new", 4, false), "Убрать 4 товар(ов) из «Выбор Kyko»?");
});

test("markup: a sign either way, one decimal; a price below the cost reads «−»", () => {
  assert.equal(markupLabel(20000, 45000), "+125%");
  assert.equal(markupLabel(10000, 7960), "−20,4%");
  assert.equal(markupLabel(null, 45000), null);
  assert.equal(markupLabel(20000, 0), null);
});

test("a new product's first volume: something typed with no price is said, never dropped", () => {
  assert.equal(firstVolumeProblem(["", "", ""], null, "", true), null);
  assert.match(firstVolumeProblem(["4006000123459"], null, "", true), /розничную цену/);
  assert.match(firstVolumeProblem(["abc"], Number.NaN, "50", true), /розничную цену/);
  assert.match(firstVolumeProblem(["30000"], 30000, "", true), /объём в мл/);
  assert.equal(firstVolumeProblem(["30000"], 30000, "", false), null);
  assert.equal(firstVolumeProblem(["50", "30000"], 30000, "50", true), null);
});

test("bulk decant prices go in parts the server takes", () => {
  const ids = Array.from({ length: DECANT_BULK_CHUNK * 2 + 1 }, (_, i) => i);
  assert.deepEqual(
    chunks(ids, DECANT_BULK_CHUNK).map((c) => c.length),
    [DECANT_BULK_CHUNK, DECANT_BULK_CHUNK, 1],
  );
  assert.deepEqual(chunks([], 5), []);
});
