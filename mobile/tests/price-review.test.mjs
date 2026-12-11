// The review of a checked price list (lib/price-review.ts): lines handled without sending the file again.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findLines,
  handle,
  lineKey,
  loadReview,
  newReview,
  restore,
  reviewIsStale,
  saveReview,
} from "../src/lib/price-review.ts";

const line = (row, text, barcode = null) => ({ row, line: text, price: 1000 * row, barcode });

const report = () => ({
  lines: 10,
  matched: 6,
  ignored: 1,
  by_barcode: 0,
  duplicates: 0,
  unmatched: [
    line(2, "Dior Sauvage EDP 100ml"),
    line(5, "Chanel  Bleu 50 ml", "3145891073607"),
    line(7, "dior sauvage edp 100ML"),
  ],
  changes: [],
  prices_raised: 0,
});

test("a line's key evens out case and spaces", () => {
  assert.equal(lineKey("  Dior   Sauvage\tEDP "), "dior sauvage edp");
});

test("linking a line takes every row with its text out of «Не сопоставлено»", () => {
  const r = handle(newReview(report()), "Dior Sauvage EDP 100ml", "linked", {
    label: "Dior Sauvage 100 мл",
    variant_id: 4,
  });
  assert.deepEqual(
    r.report.unmatched.map((u) => u.row),
    [5],
  );
  assert.equal(r.report.matched, 8);
  assert.equal(r.report.ignored, 1);
  assert.equal(r.handled.length, 1);
  assert.equal(r.handled[0].rows.length, 2);
  assert.equal(r.handled[0].label, "Dior Sauvage 100 мл");
});

test("«Не наш товар» counts the line as ignored, not matched", () => {
  const r = handle(newReview(report()), "Chanel Bleu 50 ml", "ignored");
  assert.equal(r.report.matched, 6);
  assert.equal(r.report.ignored, 2);
  assert.equal(r.report.unmatched.length, 2);
});

test("taking a line back puts its rows back in order and the counts as they were", () => {
  const start = newReview(report());
  const linked = handle(start, "Dior Sauvage EDP 100ml", "created");
  const back = restore(linked, "dior sauvage edp 100ml");
  assert.deepEqual(back.report, start.report);
  assert.equal(back.handled.length, 0);
});

test("a line that is not unmatched changes nothing", () => {
  const start = newReview(report());
  assert.equal(handle(start, "Something else", "linked"), start);
  assert.equal(restore(start, "Dior Sauvage EDP 100ml"), start);
});

test("the search finds lines with every word, the barcode too", () => {
  const lines = report().unmatched;
  assert.deepEqual(
    findLines(lines, "sauvage DIOR").map((u) => u.row),
    [2, 7],
  );
  assert.deepEqual(
    findLines(lines, "3145891").map((u) => u.row),
    [5],
  );
  assert.equal(findLines(lines, "  ").length, 3);
});

test("the session keeps the last review of each supplier", () => {
  const file = { uri: "file:///x.xlsx", name: "x.xlsx", type: "application/xlsx" };
  const review = newReview(report());
  saveReview(1, file, review);
  assert.equal(loadReview(1).review, review);
  assert.equal(loadReview(2), null);
  saveReview(1, null, null);
  assert.equal(loadReview(1), null);
});

test("a kept review is dropped once the supplier has a newer list, or after a day", () => {
  const checked = new Date("2026-12-07T09:00:00Z");
  const r = newReview(report(), 41, checked);
  const soon = new Date("2026-12-07T12:00:00Z");
  assert.equal(reviewIsStale(r, { id: 41 }, soon), false);
  // Wednesday's list applied on the phone after Monday's check on this screen.
  assert.equal(reviewIsStale(r, { id: 42 }, soon), true);
  assert.equal(reviewIsStale(r, null, soon), true);
  assert.equal(reviewIsStale(r, { id: 41 }, new Date("2026-12-08T09:00:01Z")), true);
  // The first list of a supplier: nothing uploaded before the check, nothing since.
  assert.equal(reviewIsStale(newReview(report(), null, checked), null, soon), false);
  assert.equal(reviewIsStale(newReview(report(), null, checked), { id: 1 }, soon), true);
  // Kept before the check time was recorded.
  assert.equal(reviewIsStale({ report: report(), handled: [] }, null, soon), true);
});

test("handling and giving back a line keeps when and against what the file was checked", () => {
  const r = newReview(report(), 7, new Date("2026-12-07T09:00:00Z"));
  const linked = handle(r, "Dior Sauvage EDP 100ml", "linked", { variant_id: 3 });
  assert.equal(linked.listId, 7);
  assert.equal(linked.checkedAt, "2026-12-07T09:00:00.000Z");
  const back = restore(linked, "Dior Sauvage EDP 100ml");
  assert.equal(back.listId, 7);
  assert.equal(back.checkedAt, r.checkedAt);
});
