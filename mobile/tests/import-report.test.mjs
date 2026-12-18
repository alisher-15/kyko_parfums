// «Импорт Excel» (lib/import-report.ts): what the check says about the file's «Остаток» column
// and what the import asks first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { importQuery, importQuestion, stockNote, volumesOf } from "../src/lib/import-report.ts";
import { buildQuery } from "../src/lib/query.ts";

const report = (over = {}) => ({
  dry_run: true,
  stock_column: true,
  stock_changes: 3,
  stock_written: false,
  ...over,
});

test("volumes are counted in the genitive", () => {
  assert.equal(volumesOf(1), "1 объёма");
  assert.equal(volumesOf(3), "3 объёмов");
  assert.equal(volumesOf(11), "11 объёмов");
  assert.equal(volumesOf(21), "21 объёма");
});

test("a check says whether the file has a stock column and what it would change", () => {
  assert.match(stockNote(report()), /изменила бы остаток у 3 объёмов/);
  assert.match(stockNote(report()), /Записать остатки из файла/);
  assert.match(stockNote(report({ stock_changes: 0 })), /не изменятся/);
  assert.match(stockNote(report({ stock_column: false })), /нет — остатки не изменятся/);
  // An older server sends none of the fields.
  assert.match(stockNote({ dry_run: true }), /нет — остатки не изменятся/);
});

test("an import says whether the stock was written", () => {
  assert.match(
    stockNote(report({ dry_run: false, stock_written: true })),
    /записаны: изменились у 3 объёмов/,
  );
  assert.match(stockNote(report({ dry_run: false })), /не записана/);
});

test("the question before an import names the file and the stock", () => {
  assert.match(importQuestion("c.xlsx", report(), true), /«c\.xlsx».*изменятся у 3 объёмов/);
  assert.match(importQuestion("c.xlsx", report(), false), /Остатки не изменятся/);
  assert.match(
    importQuestion("c.xlsx", report({ stock_column: false }), true),
    /Остатки не изменятся/,
  );
});

test("a check run with the stock on says the import will write it", () => {
  assert.match(stockNote(report(), true), /Импорт запишет остатки из файла: они изменятся у 3/);
  assert.match(stockNote(report(), false), /проверить файл снова/);
});

test("the import's stock flag reaches the server, off included", () => {
  // The app's query builder drops `false`, and a missing `stock` means «write it» on the server
  // (installed apps rely on that): an import with the switch off once wrote the file's stock.
  const params = (dryRun, sheet, stock) =>
    new URLSearchParams(buildQuery(importQuery(dryRun, sheet, stock)));
  const off = params(false, "", false);
  assert.equal(off.get("stock"), "false");
  assert.equal(off.get("dry_run"), "false");
  assert.equal(off.has("sheet"), false);
  // The check runs with the same flag as the import.
  assert.equal(params(true, " Лист1 ", false).get("stock"), "false");
  assert.equal(params(true, " Лист1 ", false).get("sheet"), "Лист1");
  assert.equal(params(true, "", true).get("stock"), "true");
  assert.equal(params(false, "", true).get("stock"), "true");
});
