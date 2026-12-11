import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { AdminScreen, Block, Toggle, confirm } from "@/components/admin/kit";
import { Button, Field, Muted, Notice, Txt } from "@/components/ui";
import type { ImportReport } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { XLSX, formWith, pickSpreadsheet, saveAndShare, type PickedFile } from "@/lib/files";
import { importQuery, importQuestion, stockNote, volumesOf } from "@/lib/import-report";
import { colors, fonts, radius } from "@/theme";

export default function ImportScreen() {
  return (
    <AdminScreen title="Импорт Excel" area={null}>
      <Import />
    </AdminScreen>
  );
}

function Import() {
  const queryClient = useQueryClient();
  const [file, setFile] = useState<PickedFile | null>(null);
  const [sheet, setSheet] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "import" | "file" | null>(null);
  // «Импортировать» writes only a file and sheet that passed «Проверить» (the site's import
  // page): the check's report, reset when the file or the sheet changes and after the import.
  const [checked, setChecked] = useState<ImportReport | null>(null);
  // The file's «Остаток» column is written only when the owner turns this on; the check runs
  // with it too, so it shows what the import will do (turning it later needs a new check).
  const [writeStock, setWriteStock] = useState(false);
  const reset = () => {
    setReport(null);
    setChecked(null);
    setWriteStock(false);
  };

  const pick = async () => {
    setError(null);
    const f = await pickSpreadsheet();
    if (f) {
      setFile(f);
      reset();
    }
  };

  const run = async (dryRun: boolean) => {
    if (!file) return;
    if (!dryRun) {
      if (!checked) return;
      if (
        !(await confirm(
          "Импортировать?",
          importQuestion(file.name, checked, writeStock),
          "Импортировать",
        ))
      )
        return;
    }
    setBusy(dryRun ? "check" : "import");
    setError(null);
    setReport(null);
    try {
      const result = await api<ImportReport>("/admin/import/catalog", {
        form: formWith(file),
        query: importQuery(dryRun, sheet, writeStock),
      });
      setReport(result);
      if (dryRun) {
        setChecked(result);
      } else {
        setChecked(null);
        setWriteStock(false);
        // A real import changes the catalog everywhere: lists, cards, prices.
        await queryClient.invalidateQueries();
      }
    } catch (e) {
      setError(errorText(e));
      if (dryRun) setChecked(null);
    } finally {
      setBusy(null);
    }
  };

  const download = async (path: string, name: string) => {
    setBusy("file");
    setError(null);
    try {
      await saveAndShare(path, name, XLSX);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          small
          kind="outline"
          icon="document-outline"
          title="Шаблон"
          disabled={busy !== null}
          onPress={() => void download("/admin/import/template", "catalog_template.xlsx")}
        />
        <Button
          small
          kind="outline"
          icon="download-outline"
          title="Весь каталог"
          disabled={busy !== null}
          onPress={() =>
            void download(
              "/admin/import/export",
              `catalog_${new Date().toISOString().slice(0, 10)}.xlsx`,
            )
          }
        />
      </View>

      <Block title="Загрузить файл">
        <Button
          kind="outline"
          icon="attach-outline"
          title={file ? file.name : "Выбрать файл .xlsx или .csv"}
          onPress={() => void pick()}
          testID="import-pick"
        />
        <Field
          label="Лист (необязательно)"
          placeholder="по умолчанию — активный"
          value={sheet}
          onChangeText={(text) => {
            setSheet(text);
            reset();
          }}
        />
        {file && (!checked || checked.stock_column) && (
          <Toggle
            label="Записать остатки из файла"
            hint={
              (checked
                ? `Изменится у ${volumesOf(checked.stock_changes ?? 0)}. `
                : "Если в файле есть колонка «Остаток». ") +
              "Минус (товар, который ждут клиенты) файл не меняет."
            }
            value={writeStock}
            onChange={(on) => {
              setWriteStock(on);
              // The check ran with the other setting: check again.
              setReport(null);
              setChecked(null);
            }}
            testID="import-stock"
          />
        )}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button
            kind="outline"
            title="Проверить"
            style={{ flex: 1 }}
            loading={busy === "check"}
            disabled={!file || busy !== null}
            onPress={() => void run(true)}
            testID="import-check"
          />
          <Button
            title="Импортировать"
            style={{ flex: 1 }}
            loading={busy === "import"}
            disabled={!file || !checked || busy !== null}
            onPress={() => void run(false)}
            testID="import-run"
          />
        </View>
        <Muted style={{ fontSize: 12 }}>
          «Проверить» ничего не записывает: покажет, что сделает импорт. «Импортировать» станет
          доступна после проверки этого файла и листа.
        </Muted>
      </Block>

      {error && <Notice tone="error">{error}</Notice>}
      {report && <Report report={report} writeStock={writeStock} />}

      <Block title="Как устроен файл">
        <Muted style={{ fontSize: 13 }}>
          Строка заголовков ищется сама; колонки узнаются по названию: Бренд, Название, Раздел, Тип,
          Категория, Пол, Стойкость, ноты, Описание, Фото, Объём, Вариант, Тестер, Распив, Розница,
          Опт, Крупный опт, Остаток, Артикул, Штрихкод (несколько — через запятую), Себестоимость,
          Активен. «Раздел» — место в каталоге: путь («Макияж / Губы») или название, которое есть
          только у одного раздела. «Вариант» — цвет, оттенок или размер для косметики и аксессуаров.
        </Muted>
        <Muted style={{ fontSize: 13 }}>
          Одна строка — товар и его объём. Строки с одинаковым брендом, названием и типом добавляют
          объёмы к одному товару. Повторный импорт обновляет товары; пустые ячейки ничего не
          затирают. Тестер — «да» в колонке «Тестер» или слово «тестер» в названии, объёме или типе.
        </Muted>
        <Muted style={{ fontSize: 13 }}>
          «Весь каталог» — товары сайта в этом же формате, по строке на объём: поправьте в Excel и
          загрузите обратно. В скачанном каталоге колонки «Остаток» нет: остатки меняются через
          склад. По себестоимости и ценам каждый объём запоминает наценку. Колонки «Цена Канат»,
          «Цена Эрик» — для сравнения, при загрузке они ничего не меняют.
        </Muted>
        <Muted style={{ fontSize: 13 }}>
          Если в вашем файле есть колонка «Остаток», проверка скажет, у скольких объёмов он
          изменится; записываются остатки, только если включить «Записать остатки из файла»
          (включите до проверки — проверка покажет то же, что сделает импорт).
        </Muted>
      </Block>
    </ScrollView>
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
    <View style={{ gap: 12 }} testID="import-report">
      <Notice tone="success">
        {report.dry_run
          ? "Проверка завершена — в базу ничего не записано. Так будет выглядеть импорт:"
          : "Импорт выполнен."}
      </Notice>
      <View style={styles.grid}>
        {stats.map(([label, value]) => (
          <View key={label} style={styles.stat}>
            <Muted style={{ fontSize: 12 }}>{label}</Muted>
            <Txt style={{ fontFamily: fonts.sansBold, fontSize: 22 }}>{value}</Txt>
          </View>
        ))}
      </View>
      <Notice tone="info">{stockNote(report, writeStock)}</Notice>
      {report.unmapped_columns.length > 0 && (
        <Notice tone="warn">
          Не распознаны колонки (пропущены): {report.unmapped_columns.join(", ")}
        </Notice>
      )}
      {report.errors.length > 0 && (
        <Block title={`Замечания · ${report.errors.length}`}>
          {report.errors.slice(0, 200).map((e, i) => (
            <Txt key={i} style={{ fontSize: 13 }}>
              <Text style={{ color: colors.muted }}>Строка {e.row}: </Text>
              {e.error}
            </Txt>
          ))}
          {report.errors.length > 200 && <Muted>…и ещё {report.errors.length - 200}</Muted>}
        </Block>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stat: {
    flexBasis: "30%",
    flexGrow: 1,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
    gap: 2,
  },
});
