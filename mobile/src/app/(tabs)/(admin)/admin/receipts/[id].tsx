import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentRef, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  AdminScreen,
  Block,
  Pill,
  VariantSearch,
  confirm,
  moneyText,
  parseMoney,
} from "@/components/admin/kit";
import { ScanField, useScanCamera, type ScanResult } from "@/components/admin/scan";
import { UnknownBarcode } from "@/components/admin/unknown";
import {
  Button,
  Chip,
  ErrorState,
  Field,
  KeyboardAvoid,
  Loader,
  Muted,
  Notice,
  Txt,
  KEYBOARD_DONE,
} from "@/components/ui";
import type { Receipt, ReceiptLine } from "@/lib/admin-types";
import { ApiError, api, errorText } from "@/lib/api";
import { dateTime, itemLabel, plural, tenge } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

export default function ReceiptScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <AdminScreen title={`Приёмка № ${id}`} area="stock">
      <ReceiptView id={Number(id)} />
    </AdminScreen>
  );
}

/** «Канат: 9 000 ₸ · Эрик: 9 500 ₸»: what each supplier's price list asks for the volume. */
function supplierPrices(line: ReceiptLine): string {
  return (
    line.supplier_prices
      // Only the suppliers with a price for this volume: a long list of «—» says nothing.
      .filter((p) => p.price !== null)
      .map((p) => `${p.supplier}: ${tenge(p.price!)}`)
      .join(" · ")
  );
}

function ReceiptView({ id }: { id: number }) {
  const queryClient = useQueryClient();
  const camera = useScanCamera();
  const base = `/admin/receipts/${id}`;
  const loaded = useApi<Receipt>(base);
  const [doc, setDoc] = useState<Receipt | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // A failed «Провести» is said in the dock, beside the button.
  const [postError, setPostError] = useState<string | null>(null);
  const receipt = doc ?? loaded.data;
  // The line just scanned is scrolled into view once it is laid out (a long receipt).
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const linesTop = useRef(0);
  const scrollTo = useRef<number | null>(null);
  const placed = (lineId: number, y: number) => {
    if (scrollTo.current !== lineId) return;
    scrollTo.current = null;
    scroller.current?.scrollTo({ y: Math.max(linesTop.current + y - 120, 0), animated: true });
  };

  if (loaded.error && !receipt)
    return <ErrorState message={loaded.error.message} onRetry={() => void loaded.refetch()} />;
  if (!receipt) return <Loader />;
  const draft = receipt.status === "draft";

  const keep = (r: Receipt) => {
    setDoc(r);
    queryClient.setQueryData([base, null], r);
    void queryClient.invalidateQueries({ queryKey: ["/admin/receipts"] });
  };
  /** A line is taken out only after asking: a stray tap would lose a counted box. */
  const removeLine = async (line: { id: number; label: string; quantity: number }) => {
    if (
      !(await confirm(
        "Убрать строку?",
        `${line.label} (${line.quantity} шт.) уйдёт из приёмки.`,
        "Убрать",
      ))
    )
      return;
    await run(() => api<Receipt>(`${base}/lines/${line.id}`, { method: "DELETE" }));
  };

  const run = async (fn: () => Promise<Receipt | void>, okText?: string) => {
    setBusy(true);
    setMsg(null);
    setPostError(null);
    try {
      const r = await fn();
      if (r) keep(r);
      if (okText) setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const scan = async (code: string): Promise<ScanResult> => {
    setPostError(null);
    let r: Receipt;
    try {
      r = await api<Receipt>(`${base}/scan`, { body: { code } });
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
    scrollTo.current = r.touched_line_id;
    keep(r);
    setUnknown(null);
    const line = r.items.find((i) => i.id === r.touched_line_id);
    if (!line) return { ok: true, title: "Добавлено в приёмку" };
    const lineUrl = `${base}/lines/${line.id}`;
    const before = line.quantity - 1; // a scan adds one unit
    return {
      ok: true,
      title: line.label,
      detail: [
        // The warehouse receives goods without purchase prices: the server leaves them out.
        r.costs_hidden
          ? null
          : line.cost_price !== null
            ? `Закупочная цена ${tenge(line.cost_price)}`
            : "Закупочная цена не указана",
        supplierPrices(line),
      ]
        .filter(Boolean)
        .join(" · "),
      quantity: {
        label: "В приёмке, шт.",
        value: line.quantity,
        min: 1,
        set: async (n) => {
          const updated = await api<Receipt>(lineUrl, { method: "PATCH", body: { quantity: n } });
          keep(updated);
          return updated.items.find((i) => i.id === line.id)?.quantity ?? n;
        },
      },
      undo: async () => {
        keep(
          await api<Receipt>(
            lineUrl,
            before > 0 ? { method: "PATCH", body: { quantity: before } } : { method: "DELETE" },
          ),
        );
      },
    };
  };

  const post = async () => {
    // The warning about lines without a purchase price sits at the end of the list, out of sight
    // of the pinned button: the question repeats it.
    const noCost = hideCosts ? 0 : receipt.items.filter((i) => i.cost_price === null).length;
    if (
      !(await confirm(
        "Провести приёмку?",
        `На склад добавится ${receipt.total_quantity} шт. После проведения документ не меняется.` +
          (noCost > 0
            ? `\nУ ${noCost} поз. нет закупочной цены: их себестоимость не изменится.`
            : ""),
        "Провести",
      ))
    ) {
      return;
    }
    setBusy(true);
    setMsg(null);
    setPostError(null);
    try {
      keep(await api<Receipt>(`${base}/post`, { method: "POST" }));
      setMsg({ ok: true, text: "Приёмка проведена, товар на складе" });
    } catch (e) {
      setPostError(errorText(e));
    } finally {
      setBusy(false);
    }
    void queryClient.invalidateQueries({ queryKey: ["/admin/stats"] });
  };
  const removeDraft = async () => {
    if (!(await confirm("Удалить черновик приёмки?", "Строки черновика пропадут.", "Удалить")))
      return;
    await run(async () => {
      await api(base, { method: "DELETE" });
      void queryClient.invalidateQueries({ queryKey: ["/admin/receipts"] });
      router.back();
    });
  };

  const withoutCost = receipt.items.filter((i) => i.cost_price === null).length;
  // The warehouse receives goods without purchase prices: the server leaves them out.
  const hideCosts = receipt.costs_hidden === true;

  return (
    <KeyboardAvoid>
      <ScrollView
        ref={scroller}
        contentContainerStyle={{ padding: 16, gap: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        <Pill tone={draft ? "gold" : "muted"} label={draft ? "Черновик" : "Проведена"} />
        <ReceiptHeader key={`${receipt.id}-${draft}`} receipt={receipt} onSaved={keep} />

        {draft && (
          <Block title="Сканер">
            <ScanField onScan={scan} cameraTitle={`Приёмка № ${receipt.id}`} camera={camera} />
            <Muted style={{ fontSize: 12 }}>
              Один скан — одна штука. Несколько одинаковых коробок — впишите количество в строке.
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
                  const r = await api<Receipt>(`${base}/scan`, { body: { code: unknown } });
                  setUnknown(null);
                  return r;
                },
                `Штрихкод привязан к «${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}», +1 шт.`,
              )
            }
          />
        )}
        {draft && (
          <Block title="Товар без штрихкода">
            <VariantSearch
              onPick={(item) =>
                void run(
                  () => api<Receipt>(`${base}/lines`, { body: { variant_id: item.variant_id } }),
                  `Добавлено: ${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`,
                )
              }
            />
          </Block>
        )}
        {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}

        <View onLayout={(e) => (linesTop.current = e.nativeEvent.layout.y)}>
          <Block title="Товары">
            <Muted style={{ fontSize: 13 }}>
              {receipt.items.length} поз. · {receipt.total_quantity} шт.
              {!hideCosts && (
                <>
                  {" · на сумму "}
                  <Txt style={{ fontFamily: fonts.sansBold, fontSize: 13 }}>
                    {tenge(receipt.total_cost)}
                  </Txt>
                </>
              )}
            </Muted>
            {receipt.items.length === 0 ? (
              <Muted style={{ textAlign: "center", paddingVertical: 8 }}>
                Отсканируйте первую коробку или найдите товар по названию.
              </Muted>
            ) : (
              receipt.items.map((line) => (
                <LineRow
                  key={`${line.id}-${line.quantity}-${line.cost_price}`}
                  line={line}
                  draft={draft}
                  hideCosts={hideCosts}
                  highlight={line.id === receipt.touched_line_id}
                  onPlaced={(y) => placed(line.id, y)}
                  disabled={busy}
                  onChange={(body) =>
                    void run(() =>
                      api<Receipt>(`${base}/lines/${line.id}`, { method: "PATCH", body }),
                    )
                  }
                  onDelete={() => void removeLine(line)}
                />
              ))
            )}
          </Block>
        </View>

        {draft ? (
          <View style={{ gap: 10 }}>
            {!hideCosts && withoutCost > 0 && receipt.items.length > 0 && (
              <Notice tone="warn">
                {`У ${withoutCost} поз. не указана закупочная цена: их себестоимость не изменится, а маржа по ним не посчитается.`}
              </Notice>
            )}
            <Button
              kind="danger"
              title="Удалить черновик"
              disabled={busy}
              onPress={() => void removeDraft()}
            />
          </View>
        ) : (
          <Muted style={{ fontSize: 13 }}>
            Проведена {receipt.posted_at ? dateTime(receipt.posted_at) : ""}
            {receipt.posted_by_email ? ` · ${receipt.posted_by_email}` : ""}. Остатки и
            себестоимость обновлены; движения видны в карточках товаров.
          </Muted>
        )}
      </ScrollView>
      {/* Pinned at the bottom, as on the till: the totals, the camera and «Провести» stay in
          sight however long the receipt. Only a draft is posted. No bottom inset of its own: the
          tab's stack already ends the screen above the tab bar. */}
      {draft && (
        <View style={styles.dock}>
          {postError && <Notice tone="error">{postError}</Notice>}
          <View style={styles.dockTotal}>
            <Txt style={styles.dockLabel} testID="receipt-counter">
              {receipt.items.length} {plural(receipt.items.length, "позиция", "позиции", "позиций")}{" "}
              · {receipt.total_quantity} шт.
            </Txt>
            {!hideCosts && (
              <Txt style={{ fontFamily: fonts.sansBold, fontSize: 16 }}>
                {tenge(receipt.total_cost)}
              </Txt>
            )}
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
              testID="receipt-post"
              title={`Провести приёмку · ${receipt.total_quantity} шт.`}
              loading={busy}
              disabled={busy || receipt.items.length === 0}
              onPress={() => void post()}
              style={[styles.dockButton, { flex: 1 }]}
            />
          </View>
        </View>
      )}
    </KeyboardAvoid>
  );
}

function ReceiptHeader({ receipt, onSaved }: { receipt: Receipt; onSaved: (r: Receipt) => void }) {
  const initial = {
    supplier: receipt.supplier ?? "",
    number: receipt.number ?? "",
    note: receipt.note ?? "",
  };
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The suppliers of «Поставщики»; «Другой…» is typed (its price list, if any, is not known).
  const { data: suppliers } = useApi<string[]>(
    receipt.status === "draft" ? "/admin/receipts/suppliers" : null,
    { registered: true },
  );
  const known = suppliers?.find(
    (n) => n.trim().toLowerCase() === form.supplier.trim().toLowerCase(),
  );
  const [other, setOther] = useState(false);
  const typed = other || (!!form.supplier.trim() && !!suppliers && !known);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  if (receipt.status !== "draft") {
    return (
      <Block>
        <Muted style={{ fontSize: 12 }}>Поставщик</Muted>
        <Txt>{receipt.supplier ?? "—"}</Txt>
        <Muted style={{ fontSize: 12 }}>Накладная</Muted>
        <Txt>{receipt.number ?? "—"}</Txt>
        {receipt.note && (
          <>
            <Muted style={{ fontSize: 12 }}>Комментарий</Muted>
            <Txt>{receipt.note}</Txt>
          </>
        )}
      </Block>
    );
  }
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<Receipt>(`/admin/receipts/${receipt.id}`, { method: "PATCH", body: form }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Block>
      <Muted style={{ fontSize: 12 }}>Поставщик</Muted>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Chip
          label="Не указан"
          active={!typed && !form.supplier.trim()}
          onPress={() => {
            setOther(false);
            setForm({ ...form, supplier: "" });
          }}
        />
        {suppliers?.map((s) => (
          <Chip
            key={s}
            label={s}
            active={!typed && known === s}
            onPress={() => {
              setOther(false);
              setForm({ ...form, supplier: s });
            }}
          />
        ))}
        <Chip
          label="Другой…"
          active={typed}
          onPress={() => {
            setOther(true);
            if (known) setForm({ ...form, supplier: "" });
          }}
        />
      </View>
      {typed && (
        <Field
          label="Другой поставщик"
          value={form.supplier}
          onChangeText={(t) => setForm({ ...form, supplier: t })}
          autoFocus={other && !form.supplier}
        />
      )}
      <Muted style={{ fontSize: 12 }}>
        Закупочная цена новых строк — из прайса этого поставщика («Поставщики»); не указан — из
        прайса основного; другой — из прошлой приёмки или себестоимости.
      </Muted>
      <Field
        label="№ накладной"
        value={form.number}
        onChangeText={(t) => setForm({ ...form, number: t })}
      />
      <Field
        label="Комментарий"
        value={form.note}
        onChangeText={(t) => setForm({ ...form, note: t })}
      />
      {error && <Notice tone="error">{error}</Notice>}
      {dirty && (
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

function LineRow({
  line,
  draft,
  highlight,
  onPlaced,
  disabled,
  onChange,
  onDelete,
  hideCosts,
}: {
  line: ReceiptLine;
  draft: boolean;
  /** No purchase price field and no sums (the warehouse role). */
  hideCosts: boolean;
  highlight: boolean;
  /** Where the row sits in the block «Товары». */
  onPlaced: (y: number) => void;
  disabled: boolean;
  onChange: (body: { quantity?: number; cost_price?: number | null }) => void;
  onDelete: () => void;
}) {
  const [qty, setQtyText] = useState(String(line.quantity));
  const [cost, setCost] = useState(moneyText(line.cost_price));
  // The latest typed text and the last quantity sent: − / + start from a typed number not saved
  // yet, and a blur right after a step doesn't send the same change twice.
  const typed = useRef(qty);
  const sent = useRef(line.quantity);
  const setQty = (t: string) => {
    typed.current = t;
    setQtyText(t);
  };
  const typedQty = () => {
    const n = Number(typed.current);
    return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : line.quantity;
  };
  const commitQty = () => {
    const n = Number(typed.current);
    if (!(Number.isInteger(n) && n >= 1 && n <= 100_000)) setQty(String(line.quantity));
    else if (n !== line.quantity && n !== sent.current) {
      sent.current = n;
      onChange({ quantity: n });
    }
  };
  const step = (by: number) => {
    const n = Math.min(100_000, Math.max(1, typedQty() + by));
    setQty(String(n));
    if (n !== line.quantity) {
      sent.current = n;
      onChange({ quantity: n });
    }
  };
  const shownQty = (() => {
    const n = Number(qty);
    return Number.isInteger(n) && n >= 1 && n <= 100_000 ? n : line.quantity;
  })();
  const commitCost = () => {
    const n = parseMoney(cost);
    if (n !== null && n < 0) {
      setCost(moneyText(line.cost_price));
      return;
    }
    if (n !== line.cost_price) onChange({ cost_price: n });
  };
  const sum = line.cost_price !== null ? line.cost_price * line.quantity : null;
  const delta =
    line.cost_price !== null && line.current_cost !== null
      ? line.cost_price - line.current_cost
      : 0;

  return (
    <View
      style={[styles.line, highlight && { backgroundColor: colors.okSoft }]}
      onLayout={(e) => onPlaced(e.nativeEvent.layout.y)}
    >
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{line.label}</Txt>
          <Muted style={{ fontSize: 12 }}>
            {line.sku ? `${line.sku} · ` : ""}
            {line.stock !== null ? `на складе ${line.stock} шт.` : ""}
            {line.current_cost !== null ? ` · себест. ${tenge(line.current_cost)}` : ""}
            {delta !== 0 && (
              <Txt style={{ fontSize: 12, color: delta > 0 ? colors.danger : colors.ok }}>
                {` (${delta > 0 ? "дороже" : "дешевле"} прежней)`}
              </Txt>
            )}
          </Muted>
          {supplierPrices(line) && <Muted style={{ fontSize: 12 }}>{supplierPrices(line)}</Muted>}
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
        {draft ? (
          <>
            <View style={styles.inline}>
              <Muted style={{ fontSize: 12 }}>Кол-во</Muted>
              <StepButton
                icon="remove"
                label="Меньше"
                disabled={disabled || shownQty <= 1}
                onPress={() => step(-1)}
              />
              <TextInput
                inputAccessoryViewButtonLabel={KEYBOARD_DONE}
                value={qty}
                editable={!disabled}
                keyboardType="number-pad"
                onChangeText={(t) => setQty(t.replace(/\D/g, ""))}
                onBlur={commitQty}
                onSubmitEditing={commitQty}
                style={[styles.input, { width: 56, textAlign: "center" }]}
                accessibilityLabel="Количество"
              />
              <StepButton
                icon="add"
                label="Больше"
                disabled={disabled || shownQty >= 100_000}
                onPress={() => step(1)}
              />
            </View>
            {!hideCosts && (
              <View style={styles.inline}>
                <Muted style={{ fontSize: 12 }}>Цена, ₸</Muted>
                <TextInput
                  inputAccessoryViewButtonLabel={KEYBOARD_DONE}
                  value={cost}
                  editable={!disabled}
                  keyboardType="decimal-pad"
                  placeholder="не указана"
                  placeholderTextColor={colors.faint}
                  onChangeText={(t) => setCost(t.replace(/[^\d.,\s]/g, ""))}
                  onBlur={commitCost}
                  onSubmitEditing={commitCost}
                  style={[styles.input, { width: 100 }]}
                  accessibilityLabel="Закупочная цена"
                />
              </View>
            )}
          </>
        ) : (
          <Txt style={{ fontSize: 14 }}>
            {hideCosts
              ? `${line.quantity} шт.`
              : `${line.quantity} шт. × ${tenge(line.cost_price)}`}
          </Txt>
        )}
        {!hideCosts && (
          <Txt style={{ marginLeft: "auto", fontFamily: fonts.sansBold }}>{tenge(sum)}</Txt>
        )}
      </View>
    </View>
  );
}

/**
 * − and + beside the quantity (the shop's QuantityStepper shows the number as text; here it is a
 * field too, for a box of 24).
 */
function StepButton({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: "add" | "remove";
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.step,
        disabled && { opacity: 0.35 },
        pressed && { backgroundColor: colors.cream },
      ]}
    >
      <Ionicons name={icon} size={18} color={colors.ink} />
    </Pressable>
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
  step: {
    width: 36,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.sm,
    backgroundColor: colors.white,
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
