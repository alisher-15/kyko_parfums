// What «Импорт Excel» says about the file's «Остаток» column and asks before an import (the
// site's lib/import-report.ts is the same). Plain logic with no React Native in it, so
// tests/import-report.test.mjs runs it in Node.
import type { ImportReport } from "./admin-types";

type StockFacts = Pick<
  ImportReport,
  "dry_run" | "stock_column" | "stock_changes" | "stock_written"
>;

/** «у 1 объёма», «у 3 объёмов», «у 21 объёма». */
export function volumesOf(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  return `${n} ${mod10 === 1 && mod100 !== 11 ? "объёма" : "объёмов"}`;
}

/** The stock column of a checked or imported file: found or not, how many volumes, written. */
export function stockNote(r: StockFacts, writeStock = false): string {
  // An older server sends none of these: it writes the column whenever the file has one.
  if (!r.stock_column) return "Колонки «Остаток» в файле нет — остатки не изменятся.";
  const n = volumesOf(r.stock_changes ?? 0);
  // A check runs with the import's own «Записать остатки из файла» (`importQuery`).
  if (r.dry_run)
    return !r.stock_changes
      ? "В файле есть колонка «Остаток», но остатки по ней не изменятся."
      : writeStock
        ? `Импорт запишет остатки из файла: они изменятся у ${n}.`
        : `В файле есть колонка «Остаток»: она изменила бы остаток у ${n}. Остатки запишутся, ` +
          "только если отметить «Записать остатки из файла» и проверить файл снова.";
  return r.stock_written
    ? `Остатки из файла записаны: изменились у ${n}.`
    : "Колонка «Остаток» не записана — остатки не изменились.";
}

/** The question before «Импортировать»: the file, and what happens to the stock. */
export function importQuestion(fileName: string, checked: StockFacts, writeStock: boolean): string {
  const stock =
    checked.stock_column && writeStock
      ? `Остатки из файла будут записаны: изменятся у ${volumesOf(checked.stock_changes ?? 0)}.`
      : "Остатки не изменятся.";
  return `Импортировать «${fileName}» в каталог? Изменения сразу попадут на сайт. ${stock}`;
}

/** The query of «Проверить» and «Импортировать»: the check runs with the same stock flag as the
 * import, so both report the same errors and counts. Every value goes as text: the app's query
 * builder drops a `false`, and the server writes the stock when `stock` is missing (installed
 * apps rely on that). */
export function importQuery(
  dryRun: boolean,
  sheet: string,
  writeStock: boolean,
): { dry_run: string; sheet: string | undefined; stock: string } {
  return {
    dry_run: dryRun ? "true" : "false",
    sheet: sheet.trim() || undefined,
    stock: writeStock ? "true" : "false",
  };
}
