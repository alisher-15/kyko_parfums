import { keepPreviousData, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { AdminScreen, ChipPicker, confirm } from "@/components/admin/kit";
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
import type { Receipt, Supplier, SupplierOrder, SupplierOrderLine } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { XLSX, saveAndShare } from "@/lib/files";
import { tenge } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { orderItems, orderTotals, startPicks, type Picks } from "@/lib/supplier-order";
import { colors, fonts, radius } from "@/theme";

export default function SupplierOrderScreen() {
  return (
    <AdminScreen title="Заказ поставщику" area={null}>
      <KeyboardAvoid>
        <OrderScreen />
      </KeyboardAvoid>
    </AdminScreen>
  );
}

/**
 * «Заказ поставщику», opened from «Приёмка» (the site's /admin/receipts/order): what to order now
 * from one supplier — the minus customers are owed and the volumes running low — as Excel or as
 * a draft receipt. Nothing is stored until «Создать приёмку».
 */
function OrderScreen() {
  const suppliers = useApi<Supplier[]>("/admin/suppliers");
  const [chosen, setChosen] = useState<number | null>(null);
  const [target, setTarget] = useState("5");
  // The list is asked again after a pause in typing.
  const [t, setT] = useState(5);
  useEffect(() => {
    const timer = setTimeout(() => setT(Math.min(100, Math.max(1, Number(target) || 5))), 500);
    return () => clearTimeout(timer);
  }, [target]);
  // Whether the owner changed the shown order (a tick, a quantity, the invoice number).
  const [edited, setEdited] = useState(false);
  const supplierId =
    chosen ?? suppliers.data?.find((s) => s.is_main)?.id ?? suppliers.data?.[0]?.id ?? null;
  const order = useApi<SupplierOrder>(
    supplierId ? `/admin/supplier-orders/${supplierId}` : null,
    { target: t },
    { placeholderData: keepPreviousData },
  );
  const switchTo = async (id: number) => {
    if (id === supplierId) return;
    if (edited) {
      const ok = await confirm(
        "Перейти к другому поставщику?",
        `Правки в заказе «${order.data?.supplier ?? ""}» не сохранятся.`,
        "Перейти",
      );
      if (!ok) return;
    }
    setEdited(false);
    setChosen(id);
  };

  if (suppliers.error && !suppliers.data)
    return (
      <ErrorState message={suppliers.error.message} onRetry={() => void suppliers.refetch()} />
    );
  if (!suppliers.data) return <Loader />;

  return (
    <View style={{ flex: 1 }}>
      {/* Fixed above the list, so typing a number never loses the field. */}
      <View style={styles.bar}>
        <ChipPicker
          value={supplierId}
          options={suppliers.data.map((s) => ({
            value: s.id,
            label: s.is_main ? `${s.name} (основной)` : s.name,
          }))}
          onChange={(v) => v !== null && void switchTo(v)}
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Muted style={{ fontSize: 13 }}>Пополнять до, шт.</Muted>
          <TextInput
            inputAccessoryViewButtonLabel={KEYBOARD_DONE}
            value={target}
            onChangeText={(x) => setTarget(x.replace(/\D/g, "").slice(0, 3))}
            onBlur={() => setTarget(String(Math.min(100, Math.max(1, Number(target) || 5))))}
            keyboardType="number-pad"
            style={styles.input}
            accessibilityLabel="Пополнять до, шт."
          />
          {order.isFetching && <Loader style={{ marginLeft: "auto", padding: 0 }} />}
        </View>
      </View>
      {order.error && !order.data ? (
        <View style={{ padding: 16 }}>
          <Notice tone="error">{order.error.message}</Notice>
        </View>
      ) : !order.data ? (
        <Loader />
      ) : (
        <OrderView
          key={`${order.data.supplier_id}-${order.data.target}`}
          order={order.data}
          onSupplier={(id) => void switchTo(id)}
          onEdited={() => setEdited(true)}
        />
      )}
    </View>
  );
}

type Row =
  | { kind: "title"; key: string; text: string; hint?: string }
  | { kind: "line"; key: string; line: SupplierOrderLine };

function OrderView({
  order,
  onSupplier,
  onEdited,
}: {
  order: SupplierOrder;
  onSupplier: (id: number) => void;
  onEdited: () => void;
}) {
  const queryClient = useQueryClient();
  const [picks, setPicks] = useState<Picks>(() => startPicks(order));
  const [number, setNumberText] = useState("");
  const setNumber = (v: string) => {
    setNumberText(v);
    onEdited();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = [...order.lines, ...order.no_price];
  const items = orderItems(picks, all);
  const totals = orderTotals(picks, all);

  const set = (id: number, change: Partial<Picks[number]>) => {
    setPicks((p) => ({ ...p, [id]: { ...p[id], ...change } }));
    onEdited();
  };

  const excel = async () => {
    setError(null);
    try {
      await saveAndShare(
        `/admin/supplier-orders/${order.supplier_id}/export`,
        `заказ_${order.supplier}.xlsx`,
        XLSX,
        {
          target: order.target,
          items: items.map((i) => `${i.variant_id}:${i.quantity}`).join(","),
        },
      );
    } catch (e) {
      setError(errorText(e));
    }
  };

  const createReceipt = async () => {
    const ok = await confirm(
      "Создать приёмку?",
      `Черновик приёмки от «${order.supplier}»: ${totals.lines} поз., ${totals.quantity} шт.`,
      "Создать",
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Receipt>(`/admin/supplier-orders/${order.supplier_id}/receipt`, {
        body: { items, number: number.trim() || null },
      });
      void queryClient.invalidateQueries({ queryKey: ["/admin/receipts"] });
      router.replace({ pathname: "/admin/receipts/[id]", params: { id: r.id } });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const rows: Row[] = [
    { kind: "title", key: "main", text: `У ${order.supplier}: ${order.lines.length}` },
    ...order.lines.map((line): Row => ({ kind: "line", key: `l${line.variant_id}`, line })),
  ];
  if (order.no_price.length) {
    rows.push({
      kind: "title",
      key: "none",
      text: `Нет цены ни у одного поставщика: ${order.no_price.length}`,
      hint: "Их нет в прайсах. Отметьте, если заказываете их здесь: в приёмке цена возьмётся из прошлой приёмки или себестоимости.",
    });
    for (const line of order.no_price)
      rows.push({ kind: "line", key: `n${line.variant_id}`, line });
  }

  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.key}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }}
      ListHeaderComponent={
        <View style={{ gap: 8 }}>
          <Muted style={{ fontSize: 13 }}>
            В заказ попадают товары в минусе (их заказали покупатели — заказ закрывает минус) и
            товары с остатком от 1 до «Пополнять до» минус один (заказ доводит их до этого числа).
            Нулевой остаток не предлагается, скрытые с сайта товары не пополняются. То, что уже есть
            в черновиках приёмок, вычитается. Поставщик — как у себестоимости: основной, если у него
            есть цена, иначе самый дешёвый другой; товары без цены — в заказе основного. Ничего не
            сохраняется до «Создать приёмку».
          </Muted>
          {order.elsewhere.map((x) => (
            <Pressable
              key={x.supplier_id}
              accessibilityRole="button"
              onPress={() => onSupplier(x.supplier_id)}
            >
              <Muted style={{ fontSize: 13 }}>
                Ещё {x.lines} поз. — в заказе{" "}
                <Txt style={{ fontSize: 13, textDecorationLine: "underline" }}>{x.supplier}</Txt>
              </Muted>
            </Pressable>
          ))}
          {(order.no_price_elsewhere ?? 0) > 0 && order.main_supplier_id != null && (
            <Pressable
              accessibilityRole="button"
              onPress={() => onSupplier(order.main_supplier_id as number)}
            >
              <Muted style={{ fontSize: 13 }}>
                Ещё {order.no_price_elsewhere} поз. без цены ни у одного поставщика — в заказе{" "}
                <Txt style={{ fontSize: 13, textDecorationLine: "underline" }}>
                  {order.main_supplier}
                </Txt>
              </Muted>
            </Pressable>
          )}
        </View>
      }
      renderItem={({ item }) =>
        item.kind === "title" ? (
          <View style={{ gap: 4, marginTop: 8 }}>
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 16 }}>{item.text}</Txt>
            {item.hint && <Muted style={{ fontSize: 12 }}>{item.hint}</Muted>}
            {item.key === "main" && order.lines.length === 0 && (
              <Muted style={{ fontSize: 13 }}>Сейчас у этого поставщика заказывать нечего.</Muted>
            )}
          </View>
        ) : (
          <OrderRow
            line={item.line}
            pick={picks[item.line.variant_id]}
            onChange={(c) => set(item.line.variant_id, c)}
          />
        )
      }
      ListFooterComponent={
        <View style={styles.footer}>
          <Txt style={{ fontSize: 14 }}>
            Выбрано: <Txt style={{ fontFamily: fonts.sansBold }}>{totals.lines} поз.</Txt> ·{" "}
            {totals.quantity} шт. · по ценам поставщика{" "}
            <Txt style={{ fontFamily: fonts.sansBold }}>{tenge(totals.sum)}</Txt>
            {totals.unpriced > 0 ? ` (без цены: ${totals.unpriced} поз.)` : ""}
          </Txt>
          <Field label="№ накладной (если уже есть)" value={number} onChangeText={setNumber} />
          {error && <Notice tone="error">{error}</Notice>}
          <Button
            kind="outline"
            icon="download-outline"
            title="Скачать Excel"
            disabled={!items.length}
            onPress={() => void excel()}
          />
          <Button
            title="Создать приёмку"
            loading={busy}
            disabled={busy || !items.length}
            onPress={() => void createReceipt()}
            testID="supplier-order-receipt"
          />
        </View>
      }
    />
  );
}

function OrderRow({
  line,
  pick,
  onChange,
}: {
  line: SupplierOrderLine;
  pick: Picks[number];
  onChange: (change: Partial<Picks[number]>) => void;
}) {
  const qty = Number(pick.quantity) || 0;
  return (
    <View style={[styles.line, !pick.on && { opacity: 0.55 }]}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: pick.on }}
        accessibilityLabel={`Заказать ${line.label}`}
        onPress={() => onChange({ on: !pick.on })}
        hitSlop={6}
      >
        <Ionicons
          name={pick.on ? "checkbox" : "square-outline"}
          size={24}
          color={pick.on ? colors.goldDark : colors.muted}
        />
      </Pressable>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt
          style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}
          onPress={() => router.push(`/admin/products/${line.product_id}`)}
        >
          {line.label}
        </Txt>
        <Muted style={{ fontSize: 12 }}>
          {[line.line, line.sku, line.barcode].filter(Boolean).join(" · ")}
        </Muted>
        {(line.in_drafts ?? 0) > 0 && (
          <Txt style={{ fontSize: 12, color: colors.goldDark }}>
            уже в черновике приёмки: {line.in_drafts} шт.
          </Txt>
        )}
        <Muted style={{ fontSize: 12 }}>
          Остаток{" "}
          <Txt style={{ fontSize: 12, color: line.stock < 0 ? colors.danger : colors.ink }}>
            {line.stock}
          </Txt>{" "}
          · цена {line.price === null ? "—" : tenge(line.price)}
          {line.price !== null && pick.on ? ` · ${tenge(line.price * qty)}` : ""}
        </Muted>
      </View>
      <TextInput
        inputAccessoryViewButtonLabel={KEYBOARD_DONE}
        value={pick.quantity}
        editable={pick.on}
        keyboardType="number-pad"
        onChangeText={(t) => onChange({ quantity: t.replace(/\D/g, "") })}
        style={styles.input}
        accessibilityLabel={`Количество ${line.label}`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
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
  footer: { gap: 10, marginTop: 12 },
  bar: {
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: colors.cream,
  },
});
