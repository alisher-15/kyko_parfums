import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  AdminScreen,
  Block,
  ChipPicker,
  Pill,
  Toggle,
  VariantSearch,
  confirm,
} from "@/components/admin/kit";
import { ScanField, useScanCamera, type ScanResult } from "@/components/admin/scan";
import { UnknownBarcode } from "@/components/admin/unknown";
import {
  Button,
  ErrorState,
  Field,
  KeyboardAvoid,
  Loader,
  Muted,
  Notice,
  Txt,
  KEYBOARD_DONE,
} from "@/components/ui";
import type { CountLine, MissingLine, MissingScopes, StockCount } from "@/lib/admin-types";
import { ApiError, api, errorText } from "@/lib/api";
import { bigDifferences, dateTime, itemLabel, plural } from "@/lib/format";
import { sectionPaths } from "@/lib/count-missing";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

export default function CountScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <AdminScreen title={`Пересчёт № ${id}`} area="stock">
      <CountView id={Number(id)} />
    </AdminScreen>
  );
}

const PIN_MS = 4000;
const MISSING_REFRESH_MS = 3000;

function CountView({ id }: { id: number }) {
  const queryClient = useQueryClient();
  const camera = useScanCamera();
  const base = `/admin/counts/${id}`;
  const loaded = useApi<StockCount>(base);
  const [doc, setDoc] = useState<StockCount | null>(null);
  const latest = useRef<StockCount | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // A failed «Провести» is said in the dock, beside the button.
  const [postError, setPostError] = useState<string | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(false);
  // The line just scanned stays in «Только расхождения» a moment even when it now matches, so
  // the scan is seen; the next scan or a few seconds let it go.
  const [pinned, setPinned] = useState<number | null>(null);
  const pinTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pinTimer.current) clearTimeout(pinTimer.current);
    },
    [],
  );
  const count = doc ?? loaded.data;

  if (loaded.error && !count)
    return <ErrorState message={loaded.error.message} onRetry={() => void loaded.refetch()} />;
  if (!count) return <Loader />;
  const draft = count.status === "draft";

  const apply = (c: StockCount) => {
    latest.current = c;
    setDoc(c);
    queryClient.setQueryData([base, null], c);
    void queryClient.invalidateQueries({ queryKey: ["/admin/counts"] });
  };
  /** A line is taken out only after asking: a stray tap would lose what was counted. */
  const removeLine = async (line: { id: number; label: string }) => {
    if (!(await confirm("Убрать строку?", `${line.label} уйдёт из пересчёта.`, "Убрать"))) return;
    await run(() => api<StockCount>(`${base}/lines/${line.id}`, { method: "DELETE" }));
  };

  const run = async (fn: () => Promise<StockCount | void>, okText?: string) => {
    setBusy(true);
    setMsg(null);
    setPostError(null);
    try {
      const c = await fn();
      if (c) apply(c);
      if (okText) setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const scan = async (code: string): Promise<ScanResult> => {
    setPostError(null);
    const before = latest.current ?? count;
    let c: StockCount;
    try {
      c = await api<StockCount>(`${base}/scan`, { body: { code } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setUnknown(code);
        return {
          ok: false,
          title: `Штрихкод ${code} не найден`,
          detail: "Его нет в каталоге. Привяжите код к товару — в следующий раз он найдётся сам.",
          action: { label: "Привязать к товару", run: () => setUnknown(code) },
        };
      }
      throw e;
    }
    apply(c);
    setUnknown(null);
    if (pinTimer.current) clearTimeout(pinTimer.current);
    setPinned(c.touched_line_id);
    pinTimer.current = setTimeout(() => setPinned(null), PIN_MS);
    const line = c.items.find((i) => i.id === c.touched_line_id);
    if (!line) return { ok: true, title: "Посчитано" };
    const lineUrl = `${base}/lines/${line.id}`;
    const existed = before.items.some((i) => i.id === line.id);
    const counted = line.counted - 1;
    return {
      ok: true,
      title: line.label,
      detail: line.expected !== null ? `В системе ${line.expected} шт.` : undefined,
      quantity: {
        label: "Посчитано, шт.",
        value: line.counted,
        min: 0,
        set: async (n) => {
          const updated = await api<StockCount>(lineUrl, { method: "PATCH", body: { counted: n } });
          apply(updated);
          return updated.items.find((i) => i.id === line.id)?.counted ?? n;
        },
      },
      undo: async () => {
        apply(
          await api<StockCount>(
            lineUrl,
            existed ? { method: "PATCH", body: { counted } } : { method: "DELETE" },
          ),
        );
      },
    };
  };

  const post = async () => {
    if (
      !(await confirm(
        "Провести пересчёт?",
        `Остатки ${count.items.length} поз. станут равны посчитанному минус отложенное под неотправленные заказы.`,
        "Провести",
      ))
    ) {
      return;
    }
    // A slip («4» for «40») would set the stock wrong: a big difference is checked once more.
    const big = bigDifferences(count.items);
    if (big.needsCheck) {
      const list = big.lines
        .map((l) => {
          const d = l.counted - (l.expected ?? 0);
          return `• ${l.label}: было ${l.expected}, посчитано ${l.counted}, ${d > 0 ? "+" : ""}${d}`;
        })
        .join("\n");
      const ok = await confirm(
        "Большое расхождение — проверьте",
        list || "Расхождение по всем позициям больше 10 шт.",
        "Расхождения верные",
      );
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    setPostError(null);
    try {
      apply(await api<StockCount>(`${base}/post`, { method: "POST" }));
      setMsg({ ok: true, text: "Пересчёт проведён, остатки исправлены" });
    } catch (e) {
      setPostError(errorText(e));
    } finally {
      setBusy(false);
    }
    void queryClient.invalidateQueries({ queryKey: ["/admin/stats"] });
  };
  const remove = async () => {
    if (!(await confirm("Удалить этот пересчёт?", "Посчитанное пропадёт.", "Удалить"))) return;
    await run(async () => {
      await api(base, { method: "DELETE" });
      void queryClient.invalidateQueries({ queryKey: ["/admin/counts"] });
      router.back();
    });
  };

  const mismatches = count.items.filter((i) => i.expected !== null && i.counted !== i.expected);
  const shown = onlyDiff
    ? count.items.filter(
        (i) => i.id === pinned || (i.expected !== null && i.counted !== i.expected),
      )
    : count.items;
  const diffColor =
    count.difference < 0 ? colors.danger : count.difference > 0 ? colors.ok : colors.ink;

  return (
    <KeyboardAvoid>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        <Pill tone={draft ? "gold" : "muted"} label={draft ? "Идёт пересчёт" : "Проведена"} />
        <NoteField key={`${count.id}-${draft}`} count={count} onSaved={apply} />
        {draft && (
          <Block title="Сканер">
            <ScanField onScan={scan} cameraTitle={`Пересчёт № ${count.id}`} camera={camera} />
            <Muted style={{ fontSize: 12 }}>
              Один скан — одна штука. Несколько одинаковых — впишите количество в строке.
            </Muted>
          </Block>
        )}
        {unknown && draft && (
          <UnknownBarcode
            code={unknown}
            onCancel={() => setUnknown(null)}
            onAttached={(item) =>
              void run(
                async () => {
                  const c = await api<StockCount>(`${base}/scan`, { body: { code: unknown } });
                  setUnknown(null);
                  return c;
                },
                `Штрихкод привязан к «${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}», посчитано +1`,
              )
            }
          />
        )}
        {draft && (
          <Block title="Без штрихкода или нет на полке">
            <VariantSearch
              onPick={(item) =>
                void run(
                  () =>
                    api<StockCount>(`${base}/lines`, {
                      body: { variant_id: item.variant_id, quantity: 0 },
                    }),
                  `Добавлено: ${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)} — укажите количество`,
                )
              }
            />
          </Block>
        )}
        {draft && (
          <MissingPanel
            countId={count.id}
            lines={count.items.length}
            onAdded={(c, n) => {
              apply(c);
              const skipped = c.zero_skipped ?? 0;
              setMsg({
                ok: true,
                text:
                  `Добавлено с нулём: ${c.zero_added ?? n} поз. Если что-то из них найдётся — отсканируйте.` +
                  (skipped > 0
                    ? ` Пропущено ${skipped} поз.: они ушли в минус (должны покупателям).`
                    : ""),
              });
            }}
          />
        )}
        {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}

        <Block title="Посчитано">
          <Muted style={{ fontSize: 13 }}>
            {count.items.length} поз. · расхождений {mismatches.length} · итого{" "}
            <Txt style={{ fontFamily: fonts.sansBold, fontSize: 13, color: diffColor }}>
              {count.difference > 0 ? `+${count.difference}` : count.difference} шт.
            </Txt>
          </Muted>
          {count.items.length > 0 && (
            <Toggle label="Только расхождения" value={onlyDiff} onChange={setOnlyDiff} />
          )}
          {count.items.length === 0 ? (
            <Muted style={{ textAlign: "center", paddingVertical: 8 }}>
              Начните сканировать товар на полке.
            </Muted>
          ) : shown.length === 0 ? (
            <Muted style={{ textAlign: "center", paddingVertical: 8 }}>
              Расхождений нет: всё сошлось.
            </Muted>
          ) : (
            shown.map((line) => (
              <CountRow
                key={`${line.id}-${line.counted}`}
                line={line}
                draft={draft}
                highlight={line.id === count.touched_line_id}
                disabled={busy}
                onChange={(counted) =>
                  void run(() =>
                    api<StockCount>(`${base}/lines/${line.id}`, {
                      method: "PATCH",
                      body: { counted },
                    }),
                  )
                }
                onDelete={() => void removeLine(line)}
              />
            ))
          )}
        </Block>

        {draft ? (
          <View style={{ gap: 10 }}>
            <Muted style={{ fontSize: 12 }}>
              «В системе» — сколько должно лежать на полке сейчас: свободный остаток плюс товар,
              отложенный под неотправленные заказы. Считайте и отложенное: после проведения остаток
              станет «посчитано минус отложенное». Проводите документ сразу после подсчёта.
            </Muted>
            <Button kind="danger" title="Удалить" disabled={busy} onPress={() => void remove()} />
          </View>
        ) : (
          <Muted style={{ fontSize: 13 }}>
            Проведена {count.posted_at ? dateTime(count.posted_at) : ""}
            {count.posted_by_email ? ` · ${count.posted_by_email}` : ""}. «В системе» — остаток до
            проведения.
          </Muted>
        )}
      </ScrollView>
      {/* Pinned at the bottom, as on the till: the totals, the camera and «Провести» stay in
          sight however long the count. Only a draft is posted. No bottom inset of its own: the
          tab's stack already ends the screen above the tab bar. */}
      {draft && (
        <View style={styles.dock}>
          {postError && <Notice tone="error">{postError}</Notice>}
          <View style={styles.dockTotal}>
            <Txt style={styles.dockLabel} testID="count-counter">
              {count.items.length} {plural(count.items.length, "позиция", "позиции", "позиций")} ·
              расхождений {mismatches.length}
            </Txt>
            <Txt style={{ fontFamily: fonts.sansBold, fontSize: 16, color: diffColor }}>
              {count.difference > 0 ? `+${count.difference}` : count.difference} шт.
            </Txt>
          </View>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button
              testID="scan-camera"
              kind="outline"
              icon="scan-outline"
              title="Скан"
              accessibilityLabel="Сканировать камерой"
              onPress={() => camera.setOpen(true)}
              style={styles.dockButton}
            />
            <Button
              testID="count-post"
              title="Провести пересчёт"
              loading={busy}
              disabled={busy || count.items.length === 0}
              onPress={() => void post()}
              style={[styles.dockButton, { flex: 1 }]}
            />
          </View>
        </View>
      )}
    </KeyboardAvoid>
  );
}

/**
 * «Что не отсканировано»: the volumes of a brand or a section that should be on the shelf (stock
 * plus what open orders hold) and have no line yet; «Добавить их с 0» adds them as counted 0.
 * Minuses are left out: a 0 line would erase what customers are owed.
 */
function MissingPanel({
  countId,
  lines,
  onAdded,
}: {
  countId: number;
  lines: number;
  onAdded: (c: StockCount, n: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Asked again when the count gains lines, after a pause in scanning: each read goes over the
  // whole catalog, too much for every beep of a fast scanner.
  const [seen, setSeen] = useState(lines);
  useEffect(() => {
    if (seen === lines) return;
    const timer = setTimeout(() => setSeen(lines), MISSING_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [lines, seen]);
  const scopes = useApi<MissingScopes>(open ? `/admin/counts/${countId}/missing/scopes` : null, {
    lines: seen,
  });
  const [kind, id] = (scope ?? "").split(":");
  const query =
    kind === "brand"
      ? { brand_id: Number(id) }
      : kind === "category"
        ? { category_id: Number(id) }
        : null;
  const found = useApi<MissingLine[]>(query ? `/admin/counts/${countId}/missing` : null, {
    ...query,
    lines: seen,
  });
  const items = found.data ?? null;

  const addAll = async () => {
    if (!items?.length) return;
    const ok = await confirm(
      `Добавить ${items.length} поз. с количеством 0?`,
      "Их остаток после проведения станет 0 (минус отложенное под заказы).",
      "Добавить",
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api<StockCount>(`/admin/counts/${countId}/zero-lines`, {
        body: { variant_ids: items.map((i) => i.variant_id) },
      });
      onAdded(c, items.length);
      setSeen(c.items.length);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <Button
        kind="outline"
        icon="list-outline"
        title="Что не отсканировано"
        onPress={() => setOpen(true)}
        testID="count-missing"
      />
    );
  const path = sectionPaths(scopes.data?.categories ?? []);
  const options = [
    ...(scopes.data?.categories ?? []).map((c) => ({
      value: `category:${c.id}`,
      label: `Раздел «${path(c)}» · ${c.missing}`,
    })),
    ...(scopes.data?.brands ?? []).map((b) => ({
      value: `brand:${b.id}`,
      label: `${b.name} · ${b.missing}`,
    })),
  ];
  return (
    <Block
      title="Что не отсканировано"
      right={<Button small kind="ghost" title="Скрыть" onPress={() => setOpen(false)} />}
    >
      <Muted style={{ fontSize: 12 }}>
        Товары бренда или раздела, которые по системе есть на полке (остаток плюс отложенное под
        заказы), а в этом пересчёте их нет. Минусы сюда не попадают.
      </Muted>
      {scopes.error && <Notice tone="error">{scopes.error.message}</Notice>}
      {!scopes.data && !scopes.error && <Loader />}
      {scopes.data && options.length === 0 && (
        <Muted style={{ fontSize: 13 }}>Всё, что есть по системе, уже посчитано.</Muted>
      )}
      {options.length > 0 && (
        <ChipPicker label="Бренд или раздел" value={scope} options={options} onChange={setScope} />
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {found.error && <Notice tone="error">{found.error.message}</Notice>}
      {query && !items && !found.error && <Loader />}
      {query && items?.length === 0 && (
        <Muted style={{ fontSize: 13 }}>Здесь всё отсканировано.</Muted>
      )}
      {items && items.length > 0 && (
        <>
          {items.slice(0, 50).map((m) => (
            <View key={m.variant_id} style={styles.missing}>
              <Txt style={{ flex: 1, fontSize: 14 }}>
                {m.label}
                {m.sku ? <Txt style={{ fontSize: 12, color: colors.muted }}> · {m.sku}</Txt> : null}
              </Txt>
              <Muted style={{ fontSize: 13 }}>в системе {m.expected} шт.</Muted>
            </View>
          ))}
          {items.length > 50 && (
            <Muted style={{ fontSize: 12 }}>И ещё {items.length - 50} поз.</Muted>
          )}
          <Button
            kind="outline"
            title={`Добавить их с 0 · ${items.length} поз.`}
            loading={busy}
            disabled={busy}
            onPress={() => void addAll()}
          />
        </>
      )}
    </Block>
  );
}

function NoteField({ count, onSaved }: { count: StockCount; onSaved: (c: StockCount) => void }) {
  const [note, setNote] = useState(count.note ?? "");
  const [busy, setBusy] = useState(false);
  if (count.status !== "draft") {
    return count.note ? <Txt style={{ fontSize: 14 }}>Комментарий: {count.note}</Txt> : null;
  }
  const save = async () => {
    setBusy(true);
    try {
      onSaved(
        await api<StockCount>(`/admin/counts/${count.id}`, { method: "PATCH", body: { note } }),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Block>
      <Field
        label="Комментарий"
        placeholder="Например: витрина, склад, полка 3"
        value={note}
        onChangeText={setNote}
      />
      {note !== (count.note ?? "") && (
        <Button
          small
          kind="outline"
          title="Сохранить"
          loading={busy}
          onPress={() => void save()}
          style={{ alignSelf: "flex-start" }}
        />
      )}
    </Block>
  );
}

function CountRow({
  line,
  draft,
  highlight,
  disabled,
  onChange,
  onDelete,
}: {
  line: CountLine;
  draft: boolean;
  highlight: boolean;
  disabled: boolean;
  onChange: (counted: number) => void;
  onDelete: () => void;
}) {
  const [value, setValue] = useState(String(line.counted));
  const commit = () => {
    const n = Number(value);
    if (value !== "" && Number.isInteger(n) && n >= 0 && n !== line.counted) onChange(n);
    else setValue(String(line.counted));
  };
  const diff = line.expected === null ? null : line.counted - line.expected;
  return (
    <View style={[styles.line, highlight && { backgroundColor: colors.okSoft }]}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{line.label}</Txt>
          {line.sku && <Muted style={{ fontSize: 12 }}>{line.sku}</Muted>}
        </View>
        {draft && (
          <Pressable
            accessibilityLabel="Убрать строку"
            disabled={disabled}
            onPress={onDelete}
            hitSlop={8}
          >
            <Ionicons name="trash-outline" size={18} color={colors.muted} />
          </Pressable>
        )}
      </View>
      <View style={styles.controls}>
        <Muted style={{ fontSize: 13 }}>
          В системе: {line.expected ?? "—"}
          {line.reserved ? ` (в заказах ${line.reserved})` : ""}
        </Muted>
        {draft ? (
          <View style={styles.inline}>
            <Muted style={{ fontSize: 12 }}>Посчитано</Muted>
            <TextInput
              inputAccessoryViewButtonLabel={KEYBOARD_DONE}
              value={value}
              editable={!disabled}
              keyboardType="number-pad"
              onChangeText={(t) => setValue(t.replace(/\D/g, ""))}
              onBlur={commit}
              onSubmitEditing={commit}
              style={styles.input}
              accessibilityLabel="Посчитано"
            />
          </View>
        ) : (
          <Txt style={{ fontSize: 14 }}>
            Посчитано: <Txt style={{ fontFamily: fonts.sansBold }}>{line.counted}</Txt>
          </Txt>
        )}
        <Txt
          style={{
            marginLeft: "auto",
            fontFamily: fonts.sansBold,
            color:
              diff === null || diff === 0 ? colors.muted : diff < 0 ? colors.danger : colors.ok,
          }}
        >
          {diff === null ? "" : diff > 0 ? `+${diff}` : diff}
        </Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // As the till's dock (admin/pos.tsx).
  dock: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 8,
    backgroundColor: colors.white,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  dockTotal: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  dockLabel: { fontFamily: fonts.sansSemi, fontSize: 14, color: colors.muted },
  dockButton: { minHeight: 56 },
  missing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  line: {
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    borderRadius: radius.sm,
  },
  controls: { flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" },
  inline: { flexDirection: "row", alignItems: "center", gap: 6 },
  input: {
    width: 64,
    height: 40,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    textAlign: "right",
    fontFamily: fonts.sans,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.white,
  },
});
