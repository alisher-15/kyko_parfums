import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { sureness } from "@/components/admin/card-suggestion";
import {
  AdminScreen,
  Block,
  ChipPicker,
  KV,
  Pill,
  SearchBox,
  VariantSearch,
  confirm,
} from "@/components/admin/kit";
import { NewCardForm } from "@/components/admin/new-card-form";
import {
  Button,
  ErrorState,
  Field,
  KeyboardAvoid,
  Loader,
  Muted,
  Notice,
  Txt,
} from "@/components/ui";
import type {
  CardSuggestion,
  IgnoredLine,
  LinksReport,
  NewCardResult,
  PriceChangeLine,
  PriceFormat,
  PriceListReport,
  Supplier,
  UnmatchedLine,
  VariantSearchItem,
} from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { XLSX, formWith, pickSpreadsheet, saveAndShare, type PickedFile } from "@/lib/files";
import { dateTime, itemLabel, plural, tenge } from "@/lib/format";
import {
  findLines,
  handle,
  loadReview,
  newReview,
  restore,
  reviewIsStale,
  saveReview,
  type HandledLine,
  type Review,
} from "@/lib/price-review";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

const FORMATS: Record<PriceFormat, string> = {
  usd_1c: "Прайс-лист 1С: цена в долларах и «ОПТ,ЦЕНА» в тенге",
  barcode_kzt: "Прайс со штрихкодами: «ОПТ» в тенге",
};
const FORMAT_OPTIONS = (Object.keys(FORMATS) as PriceFormat[]).map((f) => ({
  value: f,
  label: FORMATS[f],
}));

// How many unmatched lines and changes to show before «Показать все».
const SHOWN = 20;
const IGNORED_PAGE = 50;

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const volumes = (n: number) => `${n} ${plural(n, "объёма", "объёмов", "объёмов")}`;

// Words of a price list line that say nothing about which perfume it is.
const NOISE = new Set(
  "edp edt edc eau de parfum parfume perfume extrait tester test new pour homme femme men women for spray ml m w l u".split(
    " ",
  ),
);

/** A search to start linking a line with: its first two words, without volume, type and notes. */
function guess(line: string): string {
  return line
    .replace(/\([^)]*\)/g, " ")
    .replace(/\d+([.,]\d+)?\s*(ml|мл|g)?\b/gi, " ")
    .replace(/[^\p{L}\p{N}&' -]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w.toLowerCase()))
    .slice(0, 2)
    .join(" ");
}

const pickedLabel = (v: VariantSearchItem) =>
  `${v.brand_name} ${itemLabel(v.product_name, v.volume_ml, v.is_tester, v.option, v.is_decant)}`;

export default function SuppliersScreen() {
  return (
    <AdminScreen title="Поставщики" area={null}>
      <Suppliers />
    </AdminScreen>
  );
}

function Suppliers() {
  const suppliers = useApi<Supplier[]>("/admin/suppliers");
  if (suppliers.error && !suppliers.data)
    return (
      <ErrorState message={suppliers.error.message} onRetry={() => void suppliers.refetch()} />
    );
  if (!suppliers.data) return <Loader />;
  return (
    // The new card's fields sit low in a long list: the keyboard must not cover them.
    <KeyboardAvoid>
      <FlatList
        data={suppliers.data}
        keyExtractor={(s) => String(s.id)}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
        ListHeaderComponent={
          <Muted style={{ fontSize: 13 }}>
            Себестоимость объёма — цена основного поставщика, а если у него этого товара нет — цена
            другого. Когда прайс меняет себестоимость, цены продажи считаются по наценкам объёма и
            никогда не снижаются. Сначала приложение показывает, что изменится, а применяет только
            по кнопке.
          </Muted>
        }
        renderItem={({ item }) => <SupplierCard supplier={item} />}
        ListFooterComponent={<NewSupplier />}
      />
    </KeyboardAvoid>
  );
}

/** «Добавить поставщика»: a name and one of the price list formats the app reads. */
function NewSupplier() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [format, setFormat] = useState<PriceFormat>("barcode_kzt");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <Button
        kind="outline"
        icon="add"
        title="Добавить поставщика"
        onPress={() => setOpen(true)}
        testID="supplier-add"
      />
    );
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/admin/suppliers", { body: { name: name.trim(), price_format: format } });
      setOpen(false);
      setName("");
      await queryClient.invalidateQueries({ queryKey: ["/admin/suppliers"] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Block title="Новый поставщик">
      <SupplierFields name={name} format={format} onName={setName} onFormat={setFormat} />
      <Muted style={{ fontSize: 12 }}>
        Основной поставщик не меняется: цена нового станет себестоимостью только у товаров, которых
        нет в прайсе основного.
      </Muted>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          small
          title="Добавить"
          loading={busy}
          disabled={busy || !name.trim()}
          onPress={() => void submit()}
        />
        <Button
          small
          kind="outline"
          title="Отмена"
          disabled={busy}
          onPress={() => setOpen(false)}
        />
      </View>
    </Block>
  );
}

function SupplierFields({
  name,
  format,
  onName,
  onFormat,
  formatLocked = false,
}: {
  name: string;
  format: PriceFormat;
  onName: (v: string) => void;
  onFormat: (v: PriceFormat) => void;
  /** The main supplier's 1С list is read in its format: it is shown, not changed. */
  formatLocked?: boolean;
}) {
  return (
    <>
      <Field label="Имя поставщика" value={name} onChangeText={onName} maxLength={64} />
      {formatLocked ? (
        <Muted style={{ fontSize: 13 }}>Формат прайса: {FORMATS[format]}</Muted>
      ) : (
        <ChipPicker
          label="Формат прайса"
          value={format}
          options={FORMAT_OPTIONS}
          onChange={(v) => v && onFormat(v)}
        />
      )}
    </>
  );
}

/** «Изменить»: the name and the price list format; the main supplier can't be deleted. */
function EditSupplier({
  supplier,
  onDone,
  onDeleted,
}: {
  supplier: Supplier;
  onDone: () => void;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(supplier.name);
  const [format, setFormat] = useState<PriceFormat>(supplier.price_format);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      // Draft receipts take the new name: their lists show it.
      await queryClient.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          (q.queryKey[0].startsWith("/admin/suppliers") ||
            q.queryKey[0].startsWith("/admin/receipts")),
      });
      after();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const save = () =>
    run(
      () =>
        api(`/admin/suppliers/${supplier.id}`, {
          method: "PATCH",
          body: supplier.is_main
            ? { name: name.trim() }
            : { name: name.trim(), price_format: format },
        }),
      onDone,
    );
  const remove = async () => {
    if (!(await confirm("Удалить поставщика?", `«${supplier.name}»`, "Удалить"))) return;
    await run(() => api(`/admin/suppliers/${supplier.id}`, { method: "DELETE" }), onDeleted);
  };
  return (
    <View style={styles.report}>
      <SupplierFields
        name={name}
        format={format}
        onName={setName}
        onFormat={setFormat}
        formatLocked={supplier.is_main}
      />
      <Muted style={{ fontSize: 12 }}>
        Черновики приёмок с этим поставщиком получат новое имя. Если по нему уже проведены приёмки,
        имя не меняется: они хранят его.
        {supplier.is_main
          ? " Основного поставщика удалить нельзя, его формат прайса не меняется."
          : " Удалить можно только поставщика без цен, прайсов, сопоставлений и приёмок."}
      </Muted>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          small
          title="Сохранить"
          loading={busy}
          disabled={busy || !name.trim()}
          onPress={() => void save()}
        />
        <Button small kind="outline" title="Отмена" disabled={busy} onPress={onDone} />
        {!supplier.is_main && (
          <Button
            small
            kind="ghost"
            title="Удалить поставщика"
            disabled={busy}
            onPress={() => void remove()}
          />
        )}
      </View>
    </View>
  );
}

/** The lines marked «не наш товар», with a search and «Вернуть». */
function IgnoredLines({
  supplierId,
  onReturned,
}: {
  supplierId: number;
  onReturned: (line: string) => void;
}) {
  const [q, setQ] = useState("");
  const [gone, setGone] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { ready } = useAuth();
  // A page at a time from where the last one ended, as the site does: the list can hold
  // hundreds of lines of a big 1С list.
  const path = `/admin/suppliers/${supplierId}/ignored`;
  const page = useInfiniteQuery({
    queryKey: [path, { q, paged: true }],
    queryFn: ({ pageParam }) =>
      api<IgnoredLine[]>(path, {
        query: { q: q || undefined, limit: IGNORED_PAGE + 1, offset: pageParam },
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length > IGNORED_PAGE ? pages.length * IGNORED_PAGE : undefined,
    placeholderData: keepPreviousData,
    enabled: ready,
  });
  const loaded = page.data?.pages.flatMap((p) => p.slice(0, IGNORED_PAGE));
  const items = (loaded ?? []).filter((x) => !gone.includes(x.line));
  const more = page.hasNextPage;

  const giveBack = async (line: string) => {
    setError(null);
    try {
      await api(`/admin/suppliers/${supplierId}/links`, { method: "DELETE", query: { line } });
      setGone((g) => [...g, line]);
      onReturned(line);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <View style={styles.report} testID="ignored-lines">
      <Txt style={{ fontFamily: fonts.sansSemi }}>Не наш товар</Txt>
      <Muted style={{ fontSize: 12 }}>
        «Вернуть» — строка снова будет несопоставленной в следующей проверке.
      </Muted>
      <SearchBox value={q} onChange={setQ} placeholder="Найти строку" />
      {error && <Notice tone="error">{error}</Notice>}
      {page.error && <Notice tone="error">{page.error.message}</Notice>}
      {!loaded && !page.error && <Loader />}
      {loaded && items.length === 0 && <Muted style={{ fontSize: 13 }}>Ничего не найдено</Muted>}
      {items.map((x) => (
        <View key={x.line} style={[styles.line, styles.row]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt style={{ fontSize: 14 }}>{x.line}</Txt>
            <Muted style={{ fontSize: 11 }}>{dateTime(x.created_at)}</Muted>
          </View>
          <Button small kind="outline" title="Вернуть" onPress={() => void giveBack(x.line)} />
        </View>
      ))}
      {more && (
        <Button
          small
          kind="ghost"
          title={page.isFetchingNextPage ? "Загружаю…" : "Показать ещё"}
          disabled={page.isFetchingNextPage}
          onPress={() => void page.fetchNextPage()}
        />
      )}
    </View>
  );
}

/** The supplier's latest uploaded list as the server has it now (null: none yet). */
async function latestListId(supplierId: number): Promise<number | null> {
  const all = await api<Supplier[]>("/admin/suppliers");
  return all.find((s) => s.id === supplierId)?.last_list?.id ?? null;
}

function staleText(fileName: string): string {
  return `Проверка прайса «${fileName}» сброшена: у поставщика с тех пор загружен другой прайс (или прошло больше суток). Выберите файл заново.`;
}

function SupplierCard({ supplier }: { supplier: Supplier }) {
  const queryClient = useQueryClient();
  // The checked list and its review stay for this session of the app (lib/price-review).
  // One kept from before the supplier got a newer list (or over a day old) is dropped:
  // applying that file would bring old costs back.
  const [{ stored, dropped }] = useState(() => {
    const s = loadReview(supplier.id);
    if (s && reviewIsStale(s.review, supplier.last_list)) {
      saveReview(supplier.id, null, null);
      return { stored: null, dropped: s.file.name };
    }
    return { stored: s, dropped: null };
  });
  const [file, setFile] = useState<PickedFile | null>(stored?.file ?? null);
  const [review, setReview] = useState<Review | null>(stored?.review ?? null);
  const [linksReport, setLinksReport] = useState<LinksReport | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(dropped ? staleText(dropped) : null);
  const [editing, setEditing] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  // The line just marked «Не наш товар» with one tap: «Вернуть» right under it.
  const [lastIgnored, setLastIgnored] = useState<string | null>(null);
  const last = supplier.last_list;

  useEffect(() => saveReview(supplier.id, file, review), [supplier.id, file, review]);

  // The list of suppliers and this one's «не наш товар».
  const refreshSuppliers = () =>
    void queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/admin/suppliers"),
    });

  // Costs and prices of many products may have changed.
  const reload = () =>
    queryClient.invalidateQueries({
      predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0] !== "/admin/orders",
    });

  const send = (f: PickedFile, dryRun: boolean) =>
    api<PriceListReport>(`/admin/suppliers/${supplier.id}/price-list`, {
      form: formWith(f),
      query: { dry_run: dryRun },
    });

  const check = async (f: PickedFile): Promise<PriceListReport | null> => {
    setBusy(true);
    setError(null);
    try {
      // The latest list as the server has it now (the screen's copy may lag behind an apply).
      const [report, now] = await Promise.all([send(f, true), latestListId(supplier.id)]);
      setReview(newReview(report, now));
      setLastIgnored(null);
      return report;
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setReview(null);
    setFile(null);
    setLastIgnored(null);
  };

  const pickList = async () => {
    const f = await pickSpreadsheet();
    if (!f) return;
    setFile(f);
    setReview(null);
    setNotice(null);
    setMade(null);
    await check(f);
  };

  // The supplier got a newer list elsewhere while this one waited (the list was read again):
  // the review is dropped. Adjusted while rendering, when the latest list changes.
  const lastId = last?.id ?? null;
  const [seenLastId, setSeenLastId] = useState(lastId);
  if (seenLastId !== lastId) {
    setSeenLastId(lastId);
    if (review && reviewIsStale(review, last)) {
      setNotice(staleText(file?.name ?? ""));
      close();
    }
  }

  const apply = async () => {
    if (!file || !review) return;
    // The lines handled here are priced only by a new check: the question shows what it found.
    // The list this file was checked against is looked up first: the screen may have stood
    // open while a newer list was applied elsewhere.
    setBusy(true);
    setError(null);
    let fresh: PriceListReport;
    try {
      const now = await latestListId(supplier.id);
      if (reviewIsStale(review, now === null ? null : { id: now })) {
        setNotice(staleText(file.name));
        close();
        refreshSuppliers();
        return;
      }
      fresh = await send(file, true);
      // Cancelling the question keeps the lines handled here (and their «Вернуть»).
      setReview((r) => r && { ...newReview(fresh, now), handled: r.handled });
      setLastIgnored(null);
    } catch (e) {
      setError(errorText(e));
      return;
    } finally {
      setBusy(false);
    }
    const ok = await confirm(
      "Загрузить прайс?",
      `«${file.name}»: цены продажи изменятся у ${volumes(fresh.prices_raised)}.`,
      "Применить",
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await send(file, false);
      close();
      setMade(null);
      setNotice(
        `Прайс «${file.name}» загружен: сопоставлено ${r.matched} из ${r.lines} строк, ` +
          `цены выросли у ${volumes(r.prices_raised)}.`,
      );
      await reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // A line handled here changes the report on the screen; the list is not sent again.
  const link = async (line: string, variantId: number | null, label: string | null = null) => {
    await api(`/admin/suppliers/${supplier.id}/links`, { body: { line, variant_id: variantId } });
    const kind = variantId === null ? "ignored" : "linked";
    setReview((r) => r && handle(r, line, kind, { label, variant_id: variantId }));
    setLastIgnored(variantId === null ? line : null);
    refreshSuppliers();
  };

  // The card just made from a line, until it is taken back or hidden.
  const [made, setMade] = useState<NewCardResult | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);

  const created = async (card: NewCardResult, line: string) => {
    setMade(card);
    setUndoError(null);
    setLastIgnored(null);
    setReview(
      (r) =>
        r &&
        handle(r, line, "created", { label: card.label, variant_id: card.variant_id, made: card }),
    );
    refreshSuppliers();
  };

  /** «Вернуть»: the link (or the card made from the line) is taken back; the line is unmatched again. */
  const giveBack = async (h: HandledLine) => {
    setUndoError(null);
    try {
      if (h.kind === "created" && h.made) {
        await api(`/admin/cards/${h.made.variant_id}`, {
          method: "DELETE",
          query: { product_created: h.made.product_created, brand_created: h.made.brand_created },
        });
        if (made?.variant_id === h.made.variant_id) setMade(null);
      } else {
        await api(`/admin/suppliers/${supplier.id}/links`, {
          method: "DELETE",
          query: { line: h.line },
        });
      }
      setReview((r) => r && restore(r, h.line));
      if (lastIgnored === h.line) setLastIgnored(null);
      refreshSuppliers();
    } catch (e) {
      setUndoError(errorText(e));
    }
  };

  const undo = async () => {
    if (!made) return;
    const h = review?.handled.find((x) => x.made?.variant_id === made.variant_id);
    if (h) return giveBack(h);
    setUndoError(null);
    try {
      await api(`/admin/cards/${made.variant_id}`, {
        method: "DELETE",
        query: { product_created: made.product_created, brand_created: made.brand_created },
      });
      setMade(null);
      refreshSuppliers();
    } catch (e) {
      setUndoError(errorText(e));
    }
  };

  const importLinks = async () => {
    const f = await pickSpreadsheet();
    if (!f) return;
    setBusy(true);
    setLinksError(null);
    setLinksReport(null);
    try {
      setLinksReport(
        await api<LinksReport>(`/admin/suppliers/${supplier.id}/links/import`, {
          form: formWith(f),
        }),
      );
      refreshSuppliers();
    } catch (e) {
      // Shown under the links buttons: under «Загрузить прайс» it read as a price list failure.
      setLinksError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const exportLinks = async () => {
    setLinksError(null);
    try {
      await saveAndShare(
        `/admin/suppliers/${supplier.id}/links/export`,
        `сопоставление_${supplier.name}.xlsx`,
        XLSX,
      );
    } catch (e) {
      setLinksError(errorText(e));
    }
  };

  const ignoredHandled = review?.handled.find((h) => h.line === lastIgnored) ?? null;

  return (
    <Block
      title={supplier.name}
      right={supplier.is_main ? <Text style={styles.main}>основной</Text> : undefined}
    >
      <Muted style={{ fontSize: 13 }}>{FORMATS[supplier.price_format]}</Muted>
      {editing ? (
        <EditSupplier
          supplier={supplier}
          onDone={() => setEditing(false)}
          onDeleted={() => {
            close();
            setEditing(false);
          }}
        />
      ) : (
        <Button
          small
          kind="ghost"
          icon="create-outline"
          title="Изменить"
          onPress={() => setEditing(true)}
          testID={`supplier-${supplier.id}-edit`}
        />
      )}
      <KV label="Цены у товаров" value={volumes(supplier.prices)} />
      <KV label="Строк прайса привязано" value={String(supplier.links)} />
      {supplier.ignored > 0 && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowIgnored(!showIgnored)}
          style={styles.kvLink}
        >
          <Muted style={{ fontSize: 14 }}>Не наш товар</Muted>
          <Txt style={{ fontSize: 14, textDecorationLine: "underline" }}>
            {supplier.ignored} {showIgnored ? "▲" : "▼"}
          </Txt>
        </Pressable>
      )}
      {showIgnored && (
        <IgnoredLines
          supplierId={supplier.id}
          onReturned={(line) => {
            refreshSuppliers();
            // A line given back here is unmatched in the review on the screen too.
            setReview((r) => r && restore(r, line));
          }}
        />
      )}
      <KV
        label="Последний прайс"
        value={
          last
            ? `${last.file_name}\n${dateTime(last.uploaded_at)} · сопоставлено ${last.matched} из ${last.lines}`
            : "ещё не загружали"
        }
      />
      <Button
        icon="cloud-upload-outline"
        title="Загрузить прайс"
        loading={busy && !review}
        disabled={busy}
        onPress={() => void pickList()}
        testID={`supplier-${supplier.id}-upload`}
      />
      {notice && <Notice tone="success">{notice}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {ignoredHandled && (
        <View style={[styles.row, { gap: 8 }]}>
          <Muted style={{ flex: 1, fontSize: 13 }}>«{ignoredHandled.line}» — не наш товар.</Muted>
          <Button
            small
            kind="outline"
            title="Вернуть"
            onPress={() => void giveBack(ignoredHandled)}
          />
        </View>
      )}
      {made && (
        <Notice tone="success">
          {made.product_created ? "Создан товар" : "Добавлен объём к товару"} {made.label}: строка
          привязана.
        </Notice>
      )}
      {made?.photo_note && (
        <Notice tone="warn">{`${made.photo_note}: добавьте фото в карточке.`}</Notice>
      )}
      {made && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button
            small
            kind="outline"
            title="Открыть карточку"
            onPress={() => router.push(`/admin/products/${made.product_id}`)}
          />
          <Button small kind="outline" title="Отменить" onPress={() => void undo()} />
          <Button small kind="ghost" title="Скрыть" onPress={() => setMade(null)} />
        </View>
      )}
      {undoError && <Notice tone="error">{undoError}</Notice>}
      {review && file && (
        <ReportView
          review={review}
          fileName={file.name}
          busy={busy}
          onApply={() => void apply()}
          onRefresh={() => void check(file)}
          onCancel={close}
          onLink={link}
          onGiveBack={giveBack}
          supplierId={supplier.id}
          onCreated={created}
        />
      )}
      <View style={styles.links}>
        <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
          Сопоставление строк прайса с товарами
        </Txt>
        <Muted style={{ fontSize: 12 }}>
          Приложение запоминает, какой товар какой строке прайса соответствует. Сопоставление можно
          скачать, поправить в Excel и загрузить обратно.
        </Muted>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            small
            kind="outline"
            icon="download-outline"
            title="Скачать"
            onPress={() => void exportLinks()}
          />
          <Button
            small
            kind="outline"
            icon="cloud-upload-outline"
            title="Загрузить"
            disabled={busy}
            onPress={() => void importLinks()}
          />
        </View>
        {linksError && <Notice tone="error">{linksError}</Notice>}
        {linksReport && (
          <Notice tone={linksReport.problems.length ? "warn" : "success"}>
            Строк: {linksReport.rows}, привязано: {linksReport.linked}, не наш товар:{" "}
            {linksReport.ignored}.
            {review ? " Отчёт выше это ещё не учитывает: нажмите «Обновить отчёт»." : ""}
            {linksReport.problems.length > 0 &&
              `\nНе получилось: ${linksReport.problems.length}.\n` +
                linksReport.problems
                  .slice(0, 20)
                  .map((p) => `Строка ${p.row}: ${p.line} — ${p.error}`)
                  .join("\n")}
          </Notice>
        )}
      </View>
    </Block>
  );
}

const KIND_TEXT: Record<HandledLine["kind"], string> = {
  linked: "привязана к",
  ignored: "не наш товар",
  created: "создан товар",
};

function ReportView({
  review,
  fileName,
  busy,
  onApply,
  onRefresh,
  onCancel,
  onLink,
  onGiveBack,
  supplierId,
  onCreated,
}: {
  review: Review;
  fileName: string;
  busy: boolean;
  onApply: () => void;
  onRefresh: () => void;
  onCancel: () => void;
  onLink: (line: string, variantId: number | null, label?: string | null) => Promise<void>;
  onGiveBack: (h: HandledLine) => Promise<void>;
  supplierId: number;
  onCreated: (made: NewCardResult, line: string) => Promise<void>;
}) {
  const report = review.report;
  const [allLines, setAllLines] = useState(false);
  const [allChanges, setAllChanges] = useState(false);
  const [search, setSearch] = useState("");
  const found = findLines(report.unmatched, search);
  const unmatched = allLines ? found : found.slice(0, SHOWN);
  // «Подобрать для всех»: every unmatched line, not only the ones shown (the list opens whole so
  // the answers show up as they come), one after another (the server reads the other site
  // politely), each answer shown under its line; «Остановить» stops after the line being read. A
  // line that failed is tried again by «Подобрать для остальных»; three failures in a row stop
  // the run (the site's ReportView).
  const [suggestions, setSuggestions] = useState<Record<string, CardSuggestion>>({});
  const [suggesting, setSuggesting] = useState(false);
  const [halted, setHalted] = useState<string | null>(null);
  const stop = useRef(false);
  const suggestAll = async () => {
    setSuggesting(true);
    setHalted(null);
    setAllLines(true);
    stop.current = false;
    let failedInRow = 0;
    for (const u of report.unmatched) {
      if (stop.current) break;
      const had = suggestions[u.line];
      if (had && !had.error) continue;
      try {
        const s = await api<CardSuggestion>("/admin/cards/suggest", {
          body: { line: u.line, barcode: u.barcode },
        });
        setSuggestions((all) => ({ ...all, [u.line]: s }));
        failedInRow = 0;
        if (!s.enabled) break;
      } catch (e) {
        setSuggestions((all) => ({
          ...all,
          [u.line]: { enabled: true, candidates: [], card: null, error: errorText(e) },
        }));
        failedInRow += 1;
        if (failedInRow >= 3) {
          setHalted(
            `Остановлено: три строки подряд не удалось подобрать (${errorText(e)}). Проверьте ` +
              "связь и нажмите «Подобрать для остальных».",
          );
          break;
        }
      }
    }
    setSuggesting(false);
  };
  const toSuggest = report.unmatched.length;
  // Only answers count as done: a failed line is tried again.
  const suggested = report.unmatched.filter(
    (u) => suggestions[u.line] && !suggestions[u.line].error,
  ).length;
  const failed = report.unmatched.filter((u) => suggestions[u.line]?.error).length;
  const changes = allChanges ? report.changes : report.changes.slice(0, SHOWN);
  const facts: string[] = [];
  if (report.supplier_new) facts.push(`новая цена поставщика у ${volumes(report.supplier_new)}`);
  if (report.supplier_up) facts.push(`цена поставщика выросла у ${volumes(report.supplier_up)}`);
  if (report.supplier_down) facts.push(`снизилась у ${volumes(report.supplier_down)}`);
  const edited = review.handled.length > 0;

  return (
    <View style={styles.report} testID="price-list-report">
      <Txt style={{ fontFamily: fonts.sansBold }}>
        Проверка «{fileName}» — ещё ничего не изменено
      </Txt>
      <Txt style={{ fontSize: 13 }}>
        Строк с ценой: {report.lines}. Сопоставлено: {report.matched}
        {report.by_barcode > 0 && ` (по штрихкоду ${report.by_barcode})`}, не наш товар:{" "}
        {report.ignored}, не сопоставлено: {report.unmatched.length}.
        {report.duplicates > 0 &&
          ` Строк с тем же товаром, что и в другой строке: ${report.duplicates} (берётся большая цена).`}
      </Txt>
      {facts.length > 0 && <Txt style={{ fontSize: 13 }}>{upperFirst(facts.join(", "))}.</Txt>}
      <Txt style={{ fontSize: 13 }}>
        Себестоимость выросла у {volumes(report.cost_up)}, снизилась у {volumes(report.cost_down)}
        {report.prices_kept > 0 &&
          ` (у ${volumes(report.prices_kept)} цены продажи остаются прежними)`}
        .{" "}
        <Text style={{ fontFamily: fonts.sansBold }}>
          Цены продажи вырастут у {volumes(report.prices_raised)}.
        </Text>
        {report.remembered > 0 &&
          ` У ${volumes(report.remembered)} это первая себестоимость: запомнятся наценки их цен, цены не изменятся.`}
      </Txt>
      {edited && (
        <Notice tone="warn">
          Разобрано строк: {review.handled.length}. Их себестоимость и цены посчитаются при
          «Обновить отчёт» и перед «Применить».
        </Notice>
      )}
      {report.waiting_for_main && (
        <Notice tone="warn">
          Прайс основного поставщика ещё не загружали. Пока его нет, этот прайс только запоминает
          цены поставщика: себестоимость и цены продажи не изменятся.
        </Notice>
      )}
      <PriceListWarnings report={report} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          kind="gold"
          title="Применить"
          style={{ flexGrow: 1 }}
          loading={busy}
          disabled={busy}
          onPress={onApply}
          testID="price-list-apply"
        />
        <Button kind="outline" title="Обновить отчёт" disabled={busy} onPress={onRefresh} />
        <Button kind="outline" title="Отмена" disabled={busy} onPress={onCancel} />
      </View>

      {(report.unmatched.length > 0 || search !== "") && (
        <View style={{ gap: 8 }}>
          <Txt style={{ fontFamily: fonts.sansSemi }}>
            Не сопоставлено: {report.unmatched.length}
            <Text style={{ color: colors.muted, fontFamily: fonts.sans }}>
              {" "}
              — привяжите строку к товару или отметьте «не наш товар»
            </Text>
          </Txt>
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="Найти строку: бренд, название, штрихкод"
          />
          {suggesting ? (
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <Muted style={{ flex: 1, fontSize: 13 }}>
                Подбираю фото и описание: {suggested} из {toSuggest}
                {failed ? `, не удалось ${failed}` : ""}…
              </Muted>
              <Button
                small
                kind="outline"
                title="Остановить"
                onPress={() => (stop.current = true)}
              />
            </View>
          ) : suggested < toSuggest ? (
            <View style={{ gap: 6 }}>
              <Button
                small
                kind="outline"
                title={
                  suggested || failed
                    ? `Подобрать для остальных (${toSuggest - suggested})`
                    : `Подобрать фото и описание для всех (${toSuggest})`
                }
                onPress={() => void suggestAll()}
              />
              {halted ? (
                <Notice tone="error">{halted}</Notice>
              ) : (
                failed > 0 && <Notice tone="error">Не удалось подобрать: {failed}.</Notice>
              )}
            </View>
          ) : (
            <Muted style={{ fontSize: 13 }}>Подобрано для всех {toSuggest}.</Muted>
          )}
          <Muted style={{ fontSize: 12 }}>
            Ищет каждый аромат на Parfumo (около секунды на строку). Карточка создаётся, только
            когда вы нажмёте «Создать товар».
          </Muted>
          {search !== "" && found.length === 0 && (
            <Muted style={{ fontSize: 13 }}>Таких строк нет</Muted>
          )}
          {unmatched.map((u) => (
            <UnmatchedRow
              key={`${u.row}:${u.line}`}
              suggestion={suggestions[u.line] ?? null}
              item={u}
              onLink={onLink}
              supplierId={supplierId}
              onCreated={onCreated}
            />
          ))}
          {!allLines && found.length > SHOWN && (
            <Button
              small
              kind="ghost"
              title={`Показать все ${found.length}`}
              onPress={() => setAllLines(true)}
            />
          )}
        </View>
      )}

      {edited && (
        <View style={{ gap: 8 }} testID="handled-lines">
          <Txt style={{ fontFamily: fonts.sansSemi }}>
            Разобрано в этой проверке: {review.handled.length}
          </Txt>
          {review.handled.map((h) => (
            <View key={h.line} style={[styles.line, styles.row]}>
              <Txt style={{ flex: 1, fontSize: 13 }}>
                {h.line}
                <Text style={{ color: colors.muted }}>
                  {" "}
                  — {KIND_TEXT[h.kind]}
                  {h.label && h.kind !== "ignored" ? ` «${h.label}»` : ""}
                </Text>
              </Txt>
              <Button
                small
                kind="outline"
                title={h.kind === "created" ? "Отменить" : "Вернуть"}
                onPress={() => void onGiveBack(h)}
              />
            </View>
          ))}
        </View>
      )}

      {report.changes.length > 0 && (
        <View style={{ gap: 8 }}>
          <Txt style={{ fontFamily: fonts.sansSemi }}>Что изменится</Txt>
          {changes.map((c) => (
            <ChangeRow key={c.variant_id} change={c} />
          ))}
          {!allChanges && report.changes.length > SHOWN && (
            <Button
              small
              kind="ghost"
              title={`Показать все ${report.changes.length}`}
              onPress={() => setAllChanges(true)}
            />
          )}
        </View>
      )}
    </View>
  );
}

function UnmatchedRow({
  item,
  onLink,
  supplierId,
  onCreated,
  suggestion,
}: {
  suggestion: CardSuggestion | null;
  item: UnmatchedLine;
  onLink: (line: string, variantId: number | null, label?: string | null) => Promise<void>;
  supplierId: number;
  onCreated: (made: NewCardResult, line: string) => Promise<void>;
}) {
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (variantId: number | null, label: string | null = null) => {
    setBusy(true);
    setError(null);
    try {
      await onLink(item.line, variantId, label);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <View style={styles.line}>
      <Txt style={{ fontFamily: fonts.sansMedium, fontSize: 14 }}>{item.line}</Txt>
      <Muted style={{ fontSize: 12 }}>
        {tenge(item.price)}
        {item.barcode ? ` · ${item.barcode}` : ""} · строка {item.row}
      </Muted>
      <SuggestionLine suggestion={suggestion} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          small
          kind="outline"
          title="Привязать"
          disabled={busy}
          onPress={() => {
            setPicking(!picking);
            setCreating(false);
          }}
        />
        <Button
          small
          kind="outline"
          title="Создать товар"
          disabled={busy}
          onPress={() => {
            setCreating(!creating);
            setPicking(false);
          }}
        />
        {/* One tap; «Вернуть» stays right under the supplier and in «Разобрано». */}
        <Button
          small
          kind="outline"
          title="Не наш товар"
          disabled={busy}
          onPress={() => void run(null)}
        />
      </View>
      {picking && (
        <VariantSearch
          initialQuery={guess(item.line)}
          placeholder="Найдите товар на сайте"
          onPick={(v) => void run(v.variant_id, pickedLabel(v))}
        />
      )}
      {creating && (
        <NewCardForm
          line={item.line}
          barcode={item.barcode}
          supplierId={supplierId}
          onCreated={(made) => onCreated(made, item.line)}
          onCancel={() => setCreating(false)}
          onLink={(variantId, label) => run(variantId, label ?? null)}
          suggestion={suggestion}
        />
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </View>
  );
}

/** What «Подобрать для всех» found for a line: the photo, the name, how sure. */
function SuggestionLine({ suggestion }: { suggestion: CardSuggestion | null }) {
  if (!suggestion || !suggestion.enabled) return null;
  const card = suggestion.card;
  if (!card || !suggestion.candidates.length) {
    return (
      <Muted style={{ fontSize: 12 }}>
        {suggestion.error ?? "В базе ароматов не нашёлся: можно вставить ссылку в «Создать товар»"}
      </Muted>
    );
  }
  const sure = sureness(suggestion, card);
  return (
    <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      {card.image_url && (
        <Image
          source={{ uri: card.image_url }}
          contentFit="contain"
          style={{
            width: 40,
            height: 40,
            borderRadius: radius.sm,
            borderWidth: 1,
            borderColor: colors.line,
            backgroundColor: colors.white,
          }}
        />
      )}
      <Txt style={{ flex: 1, fontSize: 13 }}>
        {card.brand} {card.name}
        {card.year ? `, ${card.year}` : ""}
      </Txt>
      {sure && <Pill label={sure.label} tone={sure.tone} />}
    </View>
  );
}

function Change({ label, from, to }: { label: string; from: number | null; to: number | null }) {
  if (from === to) return <KV label={label} value={tenge(to)} />;
  return (
    <KV
      label={label}
      value={
        <>
          <Text style={{ color: colors.muted }}>{tenge(from)} → </Text>
          <Text
            style={{
              fontFamily: fonts.sansBold,
              color: from !== null && to !== null && to < from ? colors.ok : colors.ink,
            }}
          >
            {tenge(to)}
          </Text>
        </>
      }
    />
  );
}

function ChangeRow({ change: c }: { change: PriceChangeLine }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(`/admin/products/${c.product_id}`)}
      style={({ pressed }) => [styles.line, pressed && { opacity: 0.7 }]}
    >
      <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{c.label}</Txt>
      <Muted style={{ fontSize: 12 }}>{c.line}</Muted>
      <Change label="Поставщик" from={c.supplier_old} to={c.supplier_new} />
      <Change label="Себестоимость" from={c.cost_old} to={c.cost_new} />
      <Change label="Розница" from={c.retail_old} to={c.retail_new} />
      <Change label="Опт" from={c.wholesale_old} to={c.wholesale_new} />
      <Change label="Кр. опт" from={c.bulk_old} to={c.bulk_new} />
    </Pressable>
  );
}

/** What the list could not do on its own: odd costs held back, prices not read or not raised. */
function PriceListWarnings({ report }: { report: PriceListReport }) {
  const suspicious = report.suspicious ?? [];
  const unreadable = report.unreadable ?? [];
  const notRaised = report.prices_not_raised ?? 0;
  if (!suspicious.length && !unreadable.length && !notRaised) return null;
  return (
    <Notice tone="warn">
      {suspicious.length > 0 && (
        <Text>
          <Text style={{ fontFamily: fonts.sansBold }}>
            Не применится — проверьте: {suspicious.length}.
          </Text>{" "}
          Цена поставщика запомнится, а себестоимость и цены продажи останутся прежними.
          {suspicious.map((x) => `\n• ${x.label} («${x.line}»): ${x.reason}`).join("")}
          {"\n"}
        </Text>
      )}
      {unreadable.length > 0 && (
        <Text>
          <Text style={{ fontFamily: fonts.sansBold }}>
            Цена не прочитана: {unreadable.length}{" "}
            {plural(unreadable.length, "строка", "строки", "строк")}.
          </Text>
          {unreadable.map((u) => `\n• Строка ${u.row}: «${u.line}» — «${u.value}»`).join("")}
          {"\n"}
        </Text>
      )}
      {notRaised > 0 &&
        `У ${volumes(notRaised)} себестоимость вырастет, а цены продажи — нет: по наценкам оптовая цена стала бы выше розничной. Поправьте их цены вручную.`}
    </Notice>
  );
}

const styles = StyleSheet.create({
  main: { color: colors.goldDark, fontFamily: fonts.sansSemi, fontSize: 12 },
  report: {
    gap: 10,
    borderWidth: 1,
    borderColor: colors.gold,
    backgroundColor: colors.cream,
    borderRadius: radius.md,
    padding: 12,
  },
  line: {
    gap: 6,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
  links: { gap: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  kvLink: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
});
