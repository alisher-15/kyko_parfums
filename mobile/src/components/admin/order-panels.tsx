import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { QuantityStepper } from "@/components/product";
import { Button, Chip, Field, Muted, Notice, Txt } from "@/components/ui";
import type { AdminOrder, VariantSearchItem } from "@/lib/admin-types";
import { ApiError, api, errorText, newNonce, requestKey } from "@/lib/api";
import { MAX_LINE_QTY, pickVolume } from "@/lib/order-edit";
import { PAYMENT_LABELS, dateTime, itemLabel, tenge, volumeLabel } from "@/lib/format";
import { prefs } from "@/lib/storage";
import type { OrderItem, PaymentMethod } from "@/lib/types";
import { colors, fonts } from "@/theme";
import { Block, VariantSearch, confirm } from "./kit";
import { ScanField, type ScanCamera, type ScanResult } from "./scan";

const PAYMENTS: PaymentMethod[] = ["cash", "card", "transfer", "other"];

function label(i: OrderItem) {
  return `${i.brand_name} ${itemLabel(i.product_name, i.volume_ml, i.is_tester, i.option, i.is_decant)}`;
}

function useSubmit(onDone: (o: AdminOrder) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (path: string, init: { method?: string; body: unknown }) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await api<AdminOrder>(path, init));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

type Added = { variant_id: number; item: VariantSearchItem; quantity: number };

interface EditBody {
  items: { order_item_id: number; quantity: number }[];
  add: { variant_id: number; quantity: number }[];
}

/**
 * The order as the edit would leave it, worked out by the server without saving (`dry_run`),
 * as on the website: new lines' prices, units going into a backorder, the total. A refusal
 * (a volume no longer for sale) shows before «Сохранить».
 */
function useEditPreview(orderId: number, body: EditBody | null) {
  // The answer and the edit it was worked out for: an older answer is never shown.
  const [result, setResult] = useState<{
    key: string;
    preview: AdminOrder | null;
    error: string | null;
  } | null>(null);
  const key = body ? JSON.stringify(body) : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const out = await api<AdminOrder>(`/admin/orders/${orderId}/items`, {
          method: "PATCH",
          body: { ...JSON.parse(key), dry_run: true },
        });
        if (live) setResult({ key, preview: out, error: null });
      } catch (e) {
        if (live) setResult({ key, preview: null, error: errorText(e) });
      }
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [orderId, key]);
  const current = key && result?.key === key ? result : null;
  return { preview: current?.preview ?? null, refused: current?.error ?? null };
}

/** «по 12 000 ₸ · 1 шт. уйдёт под заказ» for a line of the preview. */
function previewNote(line: AdminOrder["items"][number] | undefined, price: boolean) {
  if (!line) return null;
  const parts = [];
  if (price) parts.push(`по ${tenge(line.price_applied)}`);
  if ((line.backordered ?? 0) > 0) parts.push(`${line.backordered} шт. уйдёт под заказ`);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Before the order is shipped, as on the website: change quantities (up or down), remove a line,
 * swap it for another volume, add a product. One line per volume (lib/order-edit.ts): a volume
 * the order holds gets the units on its line. The server prices what is added as the buyer would
 * be priced today and shows it before saving; extra units of a line keep its price; what isn't
 * in stock goes on backorder.
 */
export function EditItemsPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: (o: AdminOrder) => void;
  onClose: () => void;
}) {
  const active = order.items.filter((i) => i.quantity > 0);
  const [qty, setQty] = useState<Record<number, number>>(
    Object.fromEntries(active.map((i) => [i.id, i.quantity])),
  );
  const [added, setAdded] = useState<Added[]>([]);
  const [adding, setAdding] = useState(false);
  // The line whose volume is being changed: its search is open.
  const [swapping, setSwapping] = useState<number | null>(null);
  // What the last pick did when it went onto a line already there.
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useSubmit(onDone);
  const kept = active.reduce((s, i) => s + i.price_applied * (qty[i.id] ?? i.quantity), 0);
  const changed = active.filter((i) => qty[i.id] !== i.quantity);
  const allRemoved = active.every((i) => qty[i.id] === 0) && added.length === 0;
  const body: EditBody | null =
    (changed.length === 0 && added.length === 0) || allRemoved
      ? null
      : {
          items: changed.map((i) => ({ order_item_id: i.id, quantity: qty[i.id] })),
          add: added.map((a) => ({ variant_id: a.variant_id, quantity: a.quantity })),
        };
  const { preview, refused } = useEditPreview(order.id, body);
  const previewLine = (id: number) => preview?.items.find((x) => x.id === id);
  const previewOf = (variantId: number) =>
    preview?.items.find((x) => x.variant_id === variantId && x.quantity > 0);

  const pick = (item: VariantSearchItem, quantity: number, from?: number) => {
    const name = itemLabel(
      item.product_name,
      item.volume_ml,
      item.is_tester,
      item.option,
      item.is_decant,
    );
    const r = pickVolume(active, qty, added, { variant_id: item.variant_id, item, quantity }, from);
    if (r.how === "same") return;
    setQty(r.qty);
    setAdded(r.added);
    setNotice(
      r.how === "line"
        ? `${name} уже есть в заказе — количество в его строке теперь ${r.quantity} шт.`
        : r.how === "restored"
          ? `${name} возвращён в заказ (${r.quantity} шт.) по прежней цене`
          : r.how === "added"
            ? `${name} уже добавлен — теперь ${r.quantity} шт.`
            : null,
    );
  };

  return (
    <Block title="Изменить состав" style={{ borderColor: colors.warnLine }}>
      <Muted style={{ fontSize: 13 }}>
        Количество можно уменьшить или увеличить, позицию — убрать или заменить другим объёмом,
        можно добавить товар. Добавленное получает цену покупателя на сегодня, лишние штуки позиции
        — её цену в заказе. Чего нет на складе, уйдёт под заказ. Покупатель увидит изменения.
      </Muted>
      {active.map((i) => {
        const removed = qty[i.id] === 0;
        const raised = qty[i.id] > i.quantity;
        const stock = i.variant_id !== null ? order.variant_stock[i.variant_id] : undefined;
        const note = raised ? previewNote(previewLine(i.id), false) : null;
        return (
          <View key={i.id} style={{ gap: 6 }}>
            <View style={styles.line}>
              <View style={{ flex: 1, minWidth: 140 }}>
                <Txt
                  style={[
                    { fontFamily: fonts.sansSemi, fontSize: 14 },
                    removed && { textDecorationLine: "line-through", color: colors.muted },
                  ]}
                >
                  {label(i)}
                </Txt>
                <Muted style={{ fontSize: 12 }}>
                  {tenge(i.price_applied)} × {i.quantity}
                  {raised && stock !== undefined ? ` · на складе ${Math.max(stock, 0)} шт.` : ""}
                </Muted>
                {note && <Txt style={styles.preview}>{note}</Txt>}
              </View>
              {!removed && (
                <QuantityStepper
                  value={qty[i.id]}
                  // A volume gone from the catalog can only be cut.
                  onChange={(v) =>
                    setQty({
                      ...qty,
                      [i.id]: Math.max(
                        1,
                        Math.min(v, i.variant_id === null ? i.quantity : MAX_LINE_QTY),
                      ),
                    })
                  }
                />
              )}
              <Button
                small
                kind={removed ? "outline" : "danger"}
                title={removed ? "Вернуть" : "Убрать"}
                // «Вернуть» brings back the quantity the line had.
                onPress={() => setQty({ ...qty, [i.id]: removed ? i.quantity : 0 })}
              />
            </View>
            {i.variant_id !== null && !removed && (
              <Button
                small
                kind="outline"
                title={swapping === i.id ? "Не менять объём" : "Другой объём"}
                style={{ alignSelf: "flex-start" }}
                onPress={() => setSwapping(swapping === i.id ? null : i.id)}
              />
            )}
            {swapping === i.id && (
              <View style={styles.inset}>
                <Muted style={{ fontSize: 12 }}>
                  Выберите объём вместо этого: позиция уберётся, выбранный добавится ({qty[i.id]}{" "}
                  шт.; если он уже есть в заказе — к его строке)
                </Muted>
                <VariantSearch
                  initialQuery={i.product_name}
                  onPick={(item) => {
                    pick(item, qty[i.id], i.id);
                    setSwapping(null);
                  }}
                />
              </View>
            )}
          </View>
        );
      })}
      {added.map((a) => {
        const note = previewNote(previewOf(a.variant_id), true);
        return (
          <View key={a.variant_id} style={styles.line}>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
                {a.item.brand_name}{" "}
                {itemLabel(
                  a.item.product_name,
                  a.item.volume_ml,
                  a.item.is_tester,
                  a.item.option,
                  a.item.is_decant,
                )}
              </Txt>
              <Muted style={{ fontSize: 12 }}>
                новая · на складе {Math.max(a.item.stock, 0)} шт.
                {note ? "" : " · цена по уровню покупателя"}
              </Muted>
              {note && <Txt style={styles.preview}>{note}</Txt>}
            </View>
            <QuantityStepper
              value={a.quantity}
              onChange={(v) =>
                setAdded(
                  added.map((x) =>
                    x === a ? { ...x, quantity: Math.max(1, Math.min(v, MAX_LINE_QTY)) } : x,
                  ),
                )
              }
            />
            <Button
              small
              kind="outline"
              title="Убрать"
              onPress={() => setAdded(added.filter((x) => x !== a))}
            />
          </View>
        );
      })}
      {notice && <Notice tone="warn">{notice}</Notice>}
      {adding ? (
        <View style={styles.inset}>
          <Txt style={styles.label}>Добавить товар</Txt>
          <VariantSearch
            onPick={(item) => {
              pick(item, 1);
              setAdding(false);
            }}
          />
          <Button
            small
            kind="outline"
            title="Не добавлять"
            style={{ alignSelf: "flex-start" }}
            onPress={() => setAdding(false)}
          />
        </View>
      ) : (
        <Button
          small
          kind="outline"
          icon="add"
          title="Добавить товар"
          style={{ alignSelf: "flex-start" }}
          onPress={() => setAdding(true)}
        />
      )}
      <Field
        label="Причина (увидит покупатель)"
        placeholder="Нет в наличии, клиент передумал, докупил…"
        value={reason}
        onChangeText={setReason}
      />
      <Txt style={{ fontSize: 14 }}>
        Новая сумма:{" "}
        <Txt style={{ fontFamily: fonts.sansBold }}>
          {tenge(preview ? preview.total_amount : kept)}
        </Txt>
        {!preview && added.length > 0 && <Txt> + новые позиции</Txt>}
        <Muted> (было {tenge(order.total_amount)})</Muted>
      </Txt>
      {allRemoved && <Notice tone="error">Чтобы убрать всё, отмените заказ целиком.</Notice>}
      {refused && !error && <Notice tone="error">Не сохранится: {refused}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <View style={styles.buttons}>
        <Button kind="outline" title="Закрыть" onPress={onClose} style={{ flex: 1 }} />
        <Button
          title="Сохранить"
          loading={busy}
          disabled={body === null}
          style={{ flex: 1 }}
          onPress={() =>
            body &&
            void run(`/admin/orders/${order.id}/items`, {
              method: "PATCH",
              body: { ...body, reason: reason.trim() || null },
            })
          }
        />
      </View>
    </Block>
  );
}

/**
 * The buyer's name and phone, and while an online order is not shipped its city and address
 * (as on the website). Blank fields are left as they are.
 */
export function ContactsPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: (o: AdminOrder) => void;
  onClose: () => void;
}) {
  const address =
    order.channel === "online" && (order.status === "new" || order.status === "processing");
  const [form, setForm] = useState({
    contact_name: order.contact_name ?? "",
    contact_phone: order.contact_phone ?? "",
    delivery_city: order.delivery_city ?? "",
    delivery_address: order.delivery_address ?? "",
  });
  const { busy, error, run } = useSubmit(onDone);
  const set = (key: keyof typeof form) => (text: string) => setForm({ ...form, [key]: text });
  const body: Record<string, string> = {};
  const keys: (keyof typeof form)[] = address
    ? ["contact_name", "contact_phone", "delivery_city", "delivery_address"]
    : ["contact_name", "contact_phone"];
  for (const k of keys) {
    const v = form[k].trim();
    if (v && v !== (order[k] ?? "").trim()) body[k] = v;
  }
  return (
    <Block title="Данные покупателя" style={{ borderColor: colors.warnLine }}>
      <Field label="Имя" value={form.contact_name} onChangeText={set("contact_name")} />
      <Field
        label="Телефон"
        value={form.contact_phone}
        onChangeText={set("contact_phone")}
        keyboardType="phone-pad"
      />
      {address && (
        <>
          <Field label="Город" value={form.delivery_city} onChangeText={set("delivery_city")} />
          <Field
            label="Адрес доставки"
            value={form.delivery_address}
            onChangeText={set("delivery_address")}
            multiline
          />
        </>
      )}
      {!address && order.channel === "online" && (
        <Muted style={{ fontSize: 12 }}>Заказ уже отправлен — адрес доставки не меняется.</Muted>
      )}
      <Muted style={{ fontSize: 12 }}>
        Пустое поле останется как было. Изменения попадут в историю заказа.
      </Muted>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={styles.buttons}>
        <Button kind="outline" title="Отмена" onPress={onClose} style={{ flex: 1 }} />
        <Button
          title="Сохранить"
          loading={busy}
          disabled={Object.keys(body).length === 0}
          style={{ flex: 1 }}
          onPress={() => void run(`/admin/orders/${order.id}`, { method: "PATCH", body })}
        />
      </View>
    </Block>
  );
}

/** After the goods were handed over: a partial or full return. */
export function ReturnPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: (o: AdminOrder) => void;
  onClose: () => void;
}) {
  const returnable = order.items.filter((i) => i.quantity - i.returned_quantity > 0);
  const [qty, setQty] = useState<Record<number, number>>(
    Object.fromEntries(returnable.map((i) => [i.id, 0])),
  );
  const [restock, setRestock] = useState<Record<number, boolean>>(
    Object.fromEntries(returnable.map((i) => [i.id, true])),
  );
  const [method, setMethod] = useState<PaymentMethod>(order.payment_method ?? "cash");
  const [reason, setReason] = useState("");
  const { busy, error, run } = useSubmit(onDone);
  // This panel's return: a retry after a lost answer sends the same key, and the server records
  // the return once (`request_key`).
  const nonce = useRef(newNonce());
  const chosen = returnable.filter((i) => qty[i.id] > 0);
  const refund = chosen.reduce((s, i) => s + i.price_applied * qty[i.id], 0);
  const submit = async () => {
    // A return can't be taken back: it asks first, with the sum and how the money goes back.
    const ok = await confirm(
      "Оформить возврат?",
      `Вернуть покупателю ${tenge(refund)} (${PAYMENT_LABELS[method].toLowerCase()}). Отменить возврат потом нельзя.`,
      "Оформить",
    );
    if (!ok) return;
    const body = {
      items: chosen.map((i) => ({
        order_item_id: i.id,
        quantity: qty[i.id],
        restock: restock[i.id],
      })),
      refund_method: method,
      reason: reason.trim() || null,
    };
    await run(`/admin/orders/${order.id}/returns`, {
      body: { ...body, request_key: requestKey(nonce.current, body) },
    });
  };

  return (
    <Block
      title="Возврат"
      style={{ borderColor: colors.dangerLine }}
      right={
        <Button
          small
          kind="outline"
          title="Вернуть всё"
          onPress={() =>
            setQty(
              Object.fromEntries(returnable.map((i) => [i.id, i.quantity - i.returned_quantity])),
            )
          }
        />
      }
    >
      <Muted style={{ fontSize: 13 }}>
        Деньги возвращаются по цене, за которую товар был куплен (с учётом скидки).
      </Muted>
      {returnable.map((i) => {
        const left = i.quantity - i.returned_quantity;
        return (
          <View key={i.id} style={{ gap: 6 }}>
            <View style={styles.line}>
              <View style={{ flex: 1 }}>
                <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{label(i)}</Txt>
                <Muted style={{ fontSize: 12 }}>
                  {tenge(i.price_applied)} за шт. · можно вернуть {left} шт.
                </Muted>
              </View>
              <QuantityStepper
                value={qty[i.id]}
                min={0}
                onChange={(v) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(v, left)) })}
              />
            </View>
            {qty[i.id] > 0 && (
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Chip
                  label="На склад"
                  active={restock[i.id]}
                  onPress={() => setRestock({ ...restock, [i.id]: true })}
                />
                <Chip
                  label="Брак — списать"
                  active={!restock[i.id]}
                  onPress={() => setRestock({ ...restock, [i.id]: false })}
                />
              </View>
            )}
          </View>
        );
      })}
      <Txt style={styles.label}>Как вернули деньги</Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {PAYMENTS.map((p) => (
          <Chip
            key={p}
            label={PAYMENT_LABELS[p]}
            active={method === p}
            onPress={() => setMethod(p)}
          />
        ))}
      </View>
      <Field
        label="Причина"
        placeholder="Не подошёл аромат, брак, повреждена упаковка…"
        value={reason}
        onChangeText={setReason}
      />
      <Txt style={{ fontSize: 14 }}>
        К возврату: <Txt style={{ fontFamily: fonts.sansBold }}>{tenge(refund)}</Txt>
      </Txt>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={styles.buttons}>
        <Button kind="outline" title="Закрыть" onPress={onClose} style={{ flex: 1 }} />
        <Button
          kind="danger"
          title="Оформить возврат"
          loading={busy}
          disabled={chosen.length === 0}
          style={{ flex: 1 }}
          onPress={() => void submit()}
        />
      </View>
    </Block>
  );
}

type Picked = Record<number, number>; // order item id -> units scanned

/**
 * Picking an online order with the scanner: every unit is checked against the order, so the
 * wrong volume or an extra unit is caught before the parcel leaves. Stock was already taken at
 * checkout, so picking changes nothing on the server. Progress is kept on the phone.
 */
export function PickingPanel({
  order,
  canShip,
  onShip,
  onClose,
  camera,
}: {
  order: AdminOrder;
  canShip: boolean;
  onShip: () => void;
  onClose: () => void;
  /** The order screen's camera, opened by the «Сканировать» button at its bottom. */
  camera?: ScanCamera;
}) {
  const key = `kyko.picking.${order.id}`;
  const [picked, setPicked] = useState<Picked>({});
  const pickedRef = useRef<Picked>({});
  // The progress saved on this phone; a scan before it's read starts from it too.
  useEffect(() => {
    let live = true;
    void prefs.get<Picked>(key, {}).then((p) => {
      if (!live) return;
      pickedRef.current = { ...p, ...pickedRef.current };
      setPicked(pickedRef.current);
    });
    return () => {
      live = false;
    };
  }, [key]);
  const lines = order.items.filter((i) => i.quantity > 0);
  const totalNeeded = lines.reduce((s, i) => s + i.quantity, 0);
  const totalPicked = lines.reduce((s, i) => s + Math.min(picked[i.id] ?? 0, i.quantity), 0);
  const done = totalPicked >= totalNeeded;

  const update = (next: Picked) => {
    pickedRef.current = next;
    void prefs.set(key, next);
    setPicked(next);
  };
  const change = (itemId: number, delta: number) => {
    const prev = pickedRef.current;
    update({ ...prev, [itemId]: Math.max(0, (prev[itemId] ?? 0) + delta) });
  };
  const pickedNow = () =>
    lines.reduce((s, i) => s + Math.min(pickedRef.current[i.id] ?? 0, i.quantity), 0);

  const scan = async (code: string): Promise<ScanResult> => {
    let found: VariantSearchItem;
    try {
      found = await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(code)}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        return { ok: false, title: `Штрихкод ${code} не найден в каталоге` };
      }
      throw e;
    }
    const volume = volumeLabel(found.volume_ml, found.is_tester, found.option, found.is_decant);
    const name = `${found.brand_name} ${found.product_name}, ${volume}`;
    const line = lines.find((i) => i.variant_id === found.variant_id);
    if (!line) {
      const same =
        lines.find((i) => i.product_id === found.product_id && i.volume_ml === found.volume_ml) ??
        lines.find((i) => i.product_id === found.product_id);
      if (!same) return { ok: false, title: "Этого товара нет в заказе", detail: name };
      const what = same.volume_ml === found.volume_ml ? "вариант" : "объём";
      return { ok: false, title: `Не тот ${what}: ${volume}`, detail: `В заказе ${label(same)}` };
    }
    const have = pickedRef.current[line.id] ?? 0;
    if (have >= line.quantity) {
      return {
        ok: false,
        title: `Лишняя штука: ${name}`,
        detail: `Нужно ${line.quantity}, уже собрано`,
      };
    }
    change(line.id, 1);
    const left = totalNeeded - pickedNow();
    return {
      ok: true,
      title: name,
      detail: `Собрано ${have + 1} из ${line.quantity}${
        left > 0 ? ` · по заказу осталось ${left} шт.` : " · заказ собран"
      }`,
      undo: async () => change(line.id, -1),
      finished: left === 0,
    };
  };

  return (
    <Block
      title={`Сборка · ${totalPicked} из ${totalNeeded} шт.`}
      right={
        <Pressable accessibilityLabel="Закрыть сборку" onPress={onClose} hitSlop={8}>
          <Ionicons name="close" size={22} color={colors.muted} />
        </Pressable>
      }
    >
      <ScanField
        onScan={scan}
        placeholder="Сканируйте товары заказа"
        cameraTitle={`Сборка заказа № ${order.id}`}
        camera={camera}
      />
      {lines.map((i) => {
        const have = picked[i.id] ?? 0;
        const full = have >= i.quantity;
        return (
          <View key={i.id} style={styles.line}>
            <Ionicons
              name={full ? "checkmark-circle" : "ellipse-outline"}
              size={22}
              color={full ? colors.ok : colors.faint}
            />
            <Txt style={{ flex: 1, fontFamily: fonts.sansSemi, fontSize: 14 }}>{label(i)}</Txt>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Pressable
                accessibilityLabel="Убрать одну"
                disabled={have === 0}
                onPress={() => change(i.id, -1)}
                style={[styles.round, have === 0 && { opacity: 0.35 }]}
              >
                <Ionicons name="remove" size={16} color={colors.ink} />
              </Pressable>
              <Txt style={[{ fontVariant: ["tabular-nums"] }, full && { color: colors.ok }]}>
                {have} из {i.quantity}
              </Txt>
              <Pressable
                accessibilityLabel="Добавить без сканера"
                disabled={full}
                onPress={() => change(i.id, 1)}
                style={[styles.round, full && { opacity: 0.35 }]}
              >
                <Ionicons name="add" size={16} color={colors.ink} />
              </Pressable>
            </View>
          </View>
        );
      })}
      <View style={styles.buttons}>
        <Button kind="ghost" title="Начать заново" onPress={() => update({})} style={{ flex: 1 }} />
        {done && canShip && (
          <Button
            title="Отметить «Отправлен»"
            onPress={onShip}
            style={{ flex: 2 }}
            testID="pick-ship"
          />
        )}
      </View>
      {done && <Notice tone="success">Заказ собран полностью.</Notice>}
    </Block>
  );
}

/**
 * The money of a site, app or WhatsApp order: «Отметить оплату» when the customer paid (the
 * owner or a cashier; it counts in «Итоги смены» of the day), the fiscal receipt's number, and
 * the owner's «Снять отметку». The app marks a payment received now; an earlier time is set on
 * the website.
 */
export function PaymentPanel({
  order,
  till,
  owner,
  onDone,
  onStale,
}: {
  order: AdminOrder;
  /** The owner or a cashier: marks payments and types the fiscal number. */
  till: boolean;
  owner: boolean;
  onDone: (o: AdminOrder, text: string) => void;
  /** A 409: the order is no longer as shown (already marked by a retry whose answer was lost,
   * unmarked or cancelled meanwhile); the screen reloads it instead of showing an error. */
  onStale: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<PaymentMethod>("transfer");
  const [fiscal, setFiscal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (path: string, init: { method: string; body?: unknown }, text: string) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await api<AdminOrder>(path, init);
      setOpen(false);
      setFiscal(null);
      onDone(updated, text);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setOpen(false);
        setFiscal(null);
        onStale(errorText(e));
      } else {
        setError(errorText(e));
      }
    } finally {
      setBusy(false);
    }
  };
  const payment = `/admin/orders/${order.id}/payment`;

  if (order.paid_at) {
    const changed = order.paid_amount != null && order.paid_amount !== order.total_amount;
    return (
      <Block title="Оплата">
        <Txt style={{ fontFamily: fonts.sansSemi, color: colors.ok }}>
          Оплачено {tenge(order.paid_amount ?? order.total_amount)}
          {order.payment_method ? ` · ${PAYMENT_LABELS[order.payment_method]}` : ""}
        </Txt>
        <Muted style={{ fontSize: 12 }}>
          {dateTime(order.paid_at)}
          {order.paid_by_email ? ` · отметил ${order.paid_by_email}` : ""}
        </Muted>
        {changed && (
          <Txt style={{ fontSize: 13, color: colors.warn }}>
            Сумма заказа изменилась после оплаты: теперь {tenge(order.total_amount)}. Разницу нужно
            доплатить или вернуть покупателю.
          </Txt>
        )}
        {till ? (
          <View style={{ gap: 6 }}>
            <Field
              label="№ фискального чека"
              value={fiscal ?? order.fiscal_receipt ?? ""}
              onChangeText={setFiscal}
              maxLength={64}
            />
            {fiscal !== null && fiscal.trim() !== (order.fiscal_receipt ?? "") && (
              <Button
                small
                kind="outline"
                title="Сохранить номер"
                disabled={busy}
                style={{ alignSelf: "flex-start" }}
                onPress={() =>
                  void send(
                    `/admin/orders/${order.id}`,
                    // An empty number clears the saved one.
                    { method: "PATCH", body: { fiscal_receipt: fiscal.trim() } },
                    fiscal.trim() ? "Номер чека сохранён" : "Номер чека убран",
                  )
                }
              />
            )}
          </View>
        ) : (
          order.fiscal_receipt && (
            <Muted style={{ fontSize: 12 }}>Фискальный чек № {order.fiscal_receipt}</Muted>
          )
        )}
        {owner && (
          <Button
            small
            kind="ghost"
            title="Снять отметку об оплате"
            disabled={busy}
            style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
            onPress={() =>
              void confirm(
                "Снять отметку об оплате?",
                `Оплата уйдёт из итогов смены за ${dateTime(order.paid_at ?? "")}.`,
                "Снять",
              ).then((ok) => {
                if (ok) void send(payment, { method: "DELETE" }, "Отметка об оплате снята");
              })
            }
          />
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </Block>
    );
  }
  if (order.status === "cancelled") return null;
  return (
    <Block title="Оплата">
      <Muted style={{ fontSize: 13 }}>
        Оплата не отмечена. Отметьте, когда покупатель заплатил: оплата попадёт в итоги смены.
      </Muted>
      {till && !open && (
        <Button
          small
          title="Отметить оплату"
          style={{ alignSelf: "flex-start" }}
          onPress={() => setOpen(true)}
        />
      )}
      {open && (
        <View style={{ gap: 8 }}>
          <Txt style={styles.label}>Как оплатили · {tenge(order.total_amount)}</Txt>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {PAYMENTS.map((p) => (
              <Chip
                key={p}
                label={PAYMENT_LABELS[p]}
                active={method === p}
                onPress={() => setMethod(p)}
              />
            ))}
          </View>
          <Field
            label="№ фискального чека (необязательно)"
            value={fiscal ?? ""}
            onChangeText={setFiscal}
            maxLength={64}
          />
          <Muted style={{ fontSize: 12 }}>
            Время оплаты — сейчас. Если деньги пришли раньше, отметьте оплату на сайте.
          </Muted>
          <View style={styles.buttons}>
            <Button
              kind="outline"
              title="Отмена"
              onPress={() => setOpen(false)}
              style={{ flex: 1 }}
            />
            <Button
              title="Оплата получена"
              loading={busy}
              style={{ flex: 1 }}
              onPress={() =>
                void send(
                  payment,
                  { method: "POST", body: { method, fiscal_receipt: fiscal?.trim() || null } },
                  `Оплата отмечена: ${PAYMENT_LABELS[method]}`,
                )
              }
            />
          </View>
        </View>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Block>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  buttons: { flexDirection: "row", gap: 10 },
  label: { fontFamily: fonts.sansSemi, fontSize: 12, color: colors.muted },
  inset: { gap: 8, backgroundColor: colors.cream, borderRadius: 8, padding: 10 },
  preview: { fontSize: 12, color: colors.goldDark },
  round: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
});
