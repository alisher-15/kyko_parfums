"use client";

import { useRef, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Field, SuccessBox } from "@/components/ui";
import { api, downloadFile } from "@/lib/api";
import { importQuery, importQuestion, stockNote, volumesOf } from "@/lib/import-report";
import type { ImportReport } from "@/lib/types";

export default function ImportPage() {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);
  // «Импортировать» writes only a file and sheet that passed «Проверить»: the check's report,
  // reset whenever the file or the sheet changes (and after the import).
  const [checked, setChecked] = useState<ImportReport | null>(null);
  // The file's «Остаток» column is written only when the owner ticks it (installed apps that
  // don't send `stock` still get it written, as before). The check runs with it too, so it shows
  // what the import will do, the same as the app's; changing it needs a new check.
  const [writeStock, setWriteStock] = useState(false);

  const reset = () => {
    setReport(null);
    setChecked(null);
    setWriteStock(false);
  };

  const run = async (dryRun: boolean) => {
    if (!file) return;
    if (!dryRun && (!checked || !confirm(importQuestion(file.name, checked, writeStock)))) return;
    setBusy(dryRun ? "check" : "import");
    setError(null);
    setReport(null);
    const form = new FormData();
    form.append("file", file);
    try {
      const result = await api<ImportReport>("/admin/import/catalog", {
        form,
        query: importQuery(dryRun, sheet, writeStock),
      });
      setReport(result);
      if (dryRun) {
        setChecked(result);
      } else {
        // Imported: another import of the same file needs a new check.
        setChecked(null);
        setWriteStock(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (dryRun) setChecked(null);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <AdminHeader
        title="Импорт каталога из Excel"
        actions={
          <>
            <button
              className="btn btn-outline btn-sm"
              onClick={() => downloadFile("/admin/import/template", "catalog_template.xlsx")}
            >
              Скачать шаблон
            </button>
            <button
              className="btn btn-outline btn-sm"
              onClick={() =>
                downloadFile(
                  "/admin/import/export",
                  `catalog_${new Date().toISOString().slice(0, 10)}.xlsx`,
                )
              }
            >
              Скачать каталог
            </button>
          </>
        }
      />
      <div className="card space-y-3 p-5 text-sm text-muted">
        <p>
          Поддерживаются <b>.xlsx</b> и <b>.csv</b>. Строка заголовков ищется автоматически; колонки
          распознаются по названию (рус./англ.): <i>Бренд, Название, Раздел, Тип, Категория / Олфактивная
          группа, Пол, Стойкость, Верхние ноты, Ноты сердца, Базовые ноты, Описание, Фото, Объём,
          Вариант, Тестер, Распив, Цена / Розница, Опт, Крупный опт, Остаток, Артикул, Штрихкод,
          Себестоимость, Активен</i>. В ячейке «Штрихкод» можно указать несколько кодов через запятую.
          «Раздел» — место в каталоге: путь («Макияж / Губы») или название, которое есть только у
          одного раздела. «Вариант» — цвет, оттенок или размер для косметики и аксессуаров.
        </p>
        <p>
          <b>Тестеры.</b> Строка считается тестером, если в колонке «Тестер» стоит «да», или в
          названии, объёме или типе есть слово «тестер» / «tester» («Coco Mademoiselle Tester»,
          «100 мл тестер»). Слово убирается из названия, и тестер добавляется к тому же товару рядом
          с обычным флаконом, со своими ценами розница / опт / крупный опт.
        </p>
        <p>
          Одна строка = один товар (+ один объём, если заполнены объём и розничная цена). Несколько
          строк с одинаковым брендом, названием и типом добавляют объёмы к одному товару. Повторный
          импорт обновляет существующие товары: пустые ячейки не затирают данные.
        </p>
        <p>
          <b>Скачать каталог</b> — все товары сайта в этом же формате, по строке на объём. Файл
          можно поправить в Excel и загрузить обратно: товары найдутся по бренду, названию и типу.
          В скачанном каталоге колонки «Остаток» нет — остатки меняются приёмкой и инвентаризацией.
          Часть каталога (бренд, поиск, «Без штрихкода», «Без фото») выгружает кнопка «Экспорт в Excel»
          в «Товарах».
        </p>
        <p>
          <b>Остатки.</b> Если в вашем файле есть колонка «Остаток», проверка скажет, у скольких объёмов
          он изменится. Записываются остатки из файла, только если отметить «Записать остатки из файла»
          (отметьте до проверки — проверка покажет то же, что сделает импорт); минус (товар, который
          ждут клиенты по заказам) файл не меняет.
        </p>
        <p>
          <b>Сначала «Проверить».</b> «Импортировать» станет доступна после проверки этого файла и
          листа; другой файл или лист — проверьте заново.
        </p>
        <p>
          <b>Себестоимость и три цены</b> стоят в файле рядом. По ним каждый объём запоминает свою
          наценку на себестоимость для розницы, опта и крупного опта: себестоимость 10{"\u00a0"}000 ₸ и
          розница 16{"\u00a0"}000 ₸ — это 60%. Наценки видны в карточке товара. Импорт записывает и
          себестоимость, поэтому загружайте свежую выгрузку, а не старую.
        </p>
        <p>
          <b>Цена Канат и Цена Эрик</b> — цены поставщиков из их прайсов, для сравнения; пусто — у
          поставщика этого объёма нет. При загрузке файла эти колонки ничего не меняют: цены
          поставщиков приходят только из прайсов («Поставщики»).
        </p>
      </div>

      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <span className="label">Файл</span>
            <input
              ref={input}
              type="file"
              accept=".xlsx,.xlsm,.csv"
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                reset();
                // The same file picked again (changed in Excel meanwhile) fires a change too.
                e.target.value = "";
              }}
            />
            <button className="btn btn-outline" onClick={() => input.current?.click()}>
              {file ? file.name : "Выбрать файл"}
            </button>
          </div>
          <Field label="Лист (необязательно)" className="w-56">
            <input
              className="input"
              placeholder="по умолчанию — активный"
              value={sheet}
              onChange={(e) => {
                setSheet(e.target.value);
                reset();
              }}
            />
          </Field>
        </div>
        {file && (!checked || checked.stock_column) && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-gold"
              checked={writeStock}
              onChange={(e) => {
                setWriteStock(e.target.checked);
                // The check ran with the other setting: check again.
                setReport(null);
                setChecked(null);
              }}
            />
            Записать остатки из файла
            <span className="text-muted">
              {checked
                ? `(изменится у ${volumesOf(checked.stock_changes ?? 0)})`
                : "(если в файле есть колонка «Остаток»)"}
            </span>
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-outline" disabled={!file || !!busy} onClick={() => run(true)}>
            {busy === "check" ? "Проверяем…" : "Проверить (без сохранения)"}
          </button>
          <button className="btn btn-primary" disabled={!file || !checked || !!busy} onClick={() => run(false)}>
            {busy === "import" ? "Импортируем…" : "Импортировать"}
          </button>
          {file && !checked && !busy && (
            <span className="text-xs text-muted">Сначала проверьте файл — потом можно импортировать.</span>
          )}
        </div>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}
      {report && <Report report={report} writeStock={writeStock} />}
    </div>
  );
}

function Report({ report, writeStock }: { report: ImportReport; writeStock: boolean }) {
  const stats: [string, number][] = [
    ["Строк в файле", report.rows_total],
    ["Пропущено строк", report.rows_skipped],
    ["Новых брендов", report.brands_created],
    ["Новых товаров", report.products_created],
    ["Обновлено товаров", report.products_updated],
    ["Новых объёмов", report.variants_created],
    ["Обновлено объёмов", report.variants_updated],
    ["Тестеров в файле", report.tester_rows],
    ["Новых штрихкодов", report.barcodes_added],
  ];
  return (
    <div className="space-y-4">
      {report.dry_run ? (
        <SuccessBox>Проверка завершена — в базу ничего не записано. Так будет выглядеть импорт:</SuccessBox>
      ) : (
        <SuccessBox>Импорт выполнен.</SuccessBox>
      )}
      <div className="card p-4 text-sm">{stockNote(report, writeStock)}</div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label} className="card p-4">
            <div className="text-xs text-muted">{label}</div>
            <div className="text-2xl font-bold">{value}</div>
          </div>
        ))}
      </div>
      {report.unmapped_columns.length > 0 && (
        <div className="card p-4 text-sm">
          <b>Не распознаны колонки</b> (проигнорированы): {report.unmapped_columns.join(", ")}
        </div>
      )}
      {report.errors.length > 0 && (
        <div className="card overflow-x-auto p-4">
          <div className="mb-2 font-semibold">Замечания ({report.errors.length})</div>
          <table className="table-base">
            <thead>
              <tr>
                <th>Строка</th>
                <th>Проблема</th>
              </tr>
            </thead>
            <tbody>
              {report.errors.slice(0, 500).map((e, i) => (
                <tr key={i}>
                  <td>{e.row}</td>
                  <td>{e.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
