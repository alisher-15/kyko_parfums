import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from "react-native";
import { DatePicker } from "@/components/admin/date-picker";
import {
  AdminScreen,
  Block,
  KV,
  Pill,
  SearchBox,
  VariantRow,
  confirm,
} from "@/components/admin/kit";
import { ScanField, useScanCamera, type ScanResult } from "@/components/admin/scan";
import { ProductImage, QuantityStepper } from "@/components/product";
import {
  Button,
  Chip,
  Field,
  KeyboardAvoid,
  Muted,
  Notice,
  Txt,
  KEYBOARD_DONE,
} from "@/components/ui";
import type {
  AdminOrder,
  AdminUser,
  ShiftSummary,
  StoreQuote,
  StoreSummary,
  VariantSearchItem,
} from "@/lib/admin-types";
import { ApiError, api, errorText, newNonce, requestKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  PAYMENT_LABELS,
  ROLE_LABELS,
  TIER_LABELS,
  formatPhone,
  itemLabel,
  tenge,
} from "@/lib/format";
import { customerChat, phoneDigits, receiptMessage } from "@/lib/order-messages";
import { useApi } from "@/lib/queries";
import { prefs } from "@/lib/storage";
import { changeDue } from "@/lib/till";
import type { Page, PaymentMethod, PriceTier } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

interface Line {
  item: VariantSearchItem;
  quantity: number;
  discount: string; // percent, as typed
}

const TIERS: PriceTier[] = ["retail", "wholesale", "bulk"];
const PAYMENTS: PaymentMethod[] = ["cash", "card", "transfer", "other"];
// «Показать себестоимость» is remembered on this phone; off by default, customers may see it.
const SHOW_COST_KEY = "kyko.pos.showCost";

function marginText(total: number, cost: number): string {
  const margin = total - cost;
  return `маржа ${tenge(margin)}${total > 0 ? ` (${Math.round((margin / total) * 100)}%)` : ""}`;
}

export default function PosScreen() {
  return (
    <AdminScreen title="Касса" area="till">
      <Pos />
    </AdminScreen>
  );
}

function Pos() {
  const queryClient = useQueryClient();
  const camera = useScanCamera();
  const owner = useAuth().user?.role === "admin";
  const [lines, setLines] = useState<Line[]>([]);
  const linesRef = useRef<Line[]>([]);
  const [tier, setTier] = useState<PriceTier | "">("");
  const [customer, setCustomer] = useState<AdminUser | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [payment, setPayment] = useState<PaymentMethod>("cash");
  const [comment, setComment] = useState("");
  // The fiscal receipt's number from the shop's cash register, if one was printed: kept as text.
  const [fiscal, setFiscal] = useState("");
  const [discountAll, setDiscountAll] = useState("");
  // The quote with the receipt it was made for: until the quote of the receipt as it is now
  // comes back, the totals are dimmed and the sale can't be recorded.
  const [quoted, setQuoted] = useState<{ key: string; quote: StoreQuote } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One sale's key, made on its first «Провести» and renewed once it is recorded.
  const nonce = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<AdminOrder | null>(null);
  // Cash: what the buyer handed over, for the change (worked out here, not sent).
  const [received, setReceived] = useState("");
  // «Покупатель и скидка» folded under «Ещё»: opens by itself while anything in it is filled.
  const [moreOpen, setMoreOpen] = useState(false);
  const [shiftOpen, setShiftOpen] = useState(false);
  const [results, setResults] = useState<VariantSearchItem[]>([]);
  const [costOn, setCostOn] = useState(false);
  const showCost = owner && costOn;

  useEffect(() => {
    void prefs.get<boolean>(SHOW_COST_KEY, false).then(setCostOn);
  }, []);

  const items = lines.map((l) => ({
    variant_id: l.item.variant_id,
    quantity: l.quantity,
    discount_percent: Number(l.discount.replace(",", ".")) || 0,
  }));
  const quoteKey = JSON.stringify([items, tier || null, customer?.id ?? null]);
  const quote = quoted?.quote ?? null;
  const fresh = quoted?.key === quoteKey;

  // The server prices the draft receipt (a moment after each change).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const [qItems, price_tier, customer_id] = JSON.parse(quoteKey);
      api<StoreQuote>("/admin/store/quote", { body: { items: qItems, price_tier, customer_id } })
        .then((q) => {
          if (cancelled) return;
          setQuoted({ key: quoteKey, quote: q });
          setQuoteError(null);
        })
        .catch((e: unknown) => !cancelled && setQuoteError(errorText(e)));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [quoteKey]);

  const commit = (next: Line[]) => {
    linesRef.current = next;
    setLines(next);
  };
  const update = (variantId: number, patch: Partial<Line>) =>
    commit(linesRef.current.map((l) => (l.item.variant_id === variantId ? { ...l, ...patch } : l)));
  const remove = (variantId: number) =>
    commit(linesRef.current.filter((l) => l.item.variant_id !== variantId));

  /** A found product goes to the receipt; the result offers −/+ and undo. */
  const addItem = (item: VariantSearchItem): ScanResult => {
    setDone(null);
    const name = `${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`;
    const prev = linesRef.current;
    const before = prev.find((l) => l.item.variant_id === item.variant_id)?.quantity ?? 0;
    if (before >= item.stock) {
      return item.stock > 0
        ? {
            ok: false,
            title: `Больше нет на складе: ${name}`,
            detail: `На складе ${item.stock} шт., все уже в чеке`,
          }
        : { ok: false, title: `Нет на складе: ${name}` };
    }
    commit(
      before > 0
        ? prev.map((l) =>
            l.item.variant_id === item.variant_id ? { ...l, quantity: before + 1 } : l,
          )
        : [...prev, { item, quantity: 1, discount: discountAll }],
    );
    return {
      ok: true,
      title: name,
      detail: "Добавлено в чек",
      quantity: {
        label: "В чеке, шт.",
        value: before + 1,
        min: 1,
        max: item.stock,
        set: async (n) => {
          update(item.variant_id, { quantity: n });
          return n;
        },
      },
      undo: async () => {
        if (before > 0) update(item.variant_id, { quantity: before });
        else remove(item.variant_id);
      },
    };
  };

  // «В чек» on a scan's summary opens the till with ?variant=ID&at=…: that volume goes to the
  // receipt once per tap. `at` differs on every tap, so the same volume twice in a row (the next
  // customer buying the same perfume) is added again even when this screen is reused.
  const { variant: openedWith, at } = useLocalSearchParams<{ variant?: string; at?: string }>();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const id = Number(openedWith);
    const tap = `${openedWith}:${at ?? ""}`;
    if (!openedWith || handled.current === tap || !(id > 0)) return;
    handled.current = tap;
    api<VariantSearchItem>(`/admin/store/variants/${id}`)
      .then((item) => {
        const name = `${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`;
        if (!item.is_active) {
          setError(`Объём скрыт, его нельзя продать: ${name}`);
          return;
        }
        const res = addItem(item);
        if (!res.ok) setError(res.title);
      })
      .catch((e: unknown) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per tap
  }, [openedWith, at]);

  /** A barcode first; otherwise a name search, where a single hit goes to the receipt. */
  const findAndAdd = async (term: string): Promise<ScanResult> => {
    try {
      const item = await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(term)}`);
      setResults([]);
      return addItem(item);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    const found = await api<VariantSearchItem[]>("/admin/store/variants", { query: { q: term } });
    if (found.length === 1) {
      setResults([]);
      return addItem(found[0]);
    }
    setResults(found);
    return found.length
      ? { ok: false, title: "Найдено несколько товаров", detail: "Выберите нужный в списке ниже" }
      : { ok: false, title: `Не найдено: ${term}` };
  };

  const reset = () => {
    commit([]);
    setTier("");
    setCustomer(null);
    setCustomerName("");
    setCustomerPhone("");
    setPayment("cash");
    setReceived("");
    setMoreOpen(false);
    setComment("");
    setFiscal("");
    setDiscountAll("");
    setError(null);
    setResults([]);
  };

  const submit = async () => {
    if (!quote || !fresh) return;
    setBusy(true);
    setError(null);
    nonce.current ??= newNonce();
    try {
      const order = await api<AdminOrder>("/admin/store/sales", {
        body: {
          items,
          price_tier: tier || null,
          customer_id: customer?.id ?? null,
          customer_name: customer ? null : customerName,
          customer_phone: customer ? null : customerPhone,
          payment_method: payment,
          comment,
          fiscal_receipt: fiscal.trim() || null,
          // The sum in the pinned bar: a receipt that came to another total is refused, not recorded.
          expected_total: quote.total,
          request_key: requestKey(nonce.current, quoteKey),
        },
      });
      nonce.current = null;
      setDone(order);
      reset();
      void queryClient.invalidateQueries({ queryKey: ["/admin/orders"] });
      void queryClient.invalidateQueries({ queryKey: ["/admin/stats"] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const quoteLine = new Map(quote?.lines.map((l) => [l.variant_id, l]));
  const maxDiscount = quote?.max_discount_percent ?? 0;
  const costed = quote?.lines.filter((l) => l.cost_price !== null) ?? [];
  const costedCost = costed.reduce((s, l) => s + (l.cost_price ?? 0) * l.quantity, 0);
  const costedTotal = costed.reduce((s, l) => s + l.line_total, 0);
  const uncosted = (quote?.lines.length ?? 0) - costed.length;
  const filled =
    customer !== null ||
    customerName.trim() !== "" ||
    customerPhone.trim() !== "" ||
    discountAll.trim() !== "" ||
    comment.trim() !== "" ||
    fiscal.trim() !== "";
  const more = moreOpen || filled;
  const change =
    payment === "cash" && lines.length > 0 ? changeDue(quote?.total ?? 0, received) : null;
  const doneDigits = done ? phoneDigits(done.contact_phone) : null;

  return (
    <KeyboardAvoid>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        {done && (
          <Notice tone="success">
            <View style={{ gap: 6 }}>
              <Txt style={{ color: colors.ok }}>
                Продажа № {done.id} проведена на {tenge(done.total_amount)}
                {done.payment_method ? ` · ${PAYMENT_LABELS[done.payment_method]}` : ""}
                {done.fiscal_receipt ? ` · фискальный чек № ${done.fiscal_receipt}` : ""}. Остатки
                списаны.
              </Txt>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {doneDigits && (
                  <Button
                    small
                    icon="logo-whatsapp"
                    title="Отправить чек в WhatsApp"
                    style={{ backgroundColor: "#0f7b3f" }}
                    testID="pos-whatsapp-receipt"
                    onPress={() =>
                      void Linking.openURL(customerChat(doneDigits, receiptMessage(done)))
                    }
                  />
                )}
                <Button
                  small
                  kind="outline"
                  title="Открыть продажу"
                  onPress={() =>
                    router.push({ pathname: "/admin/orders/[id]", params: { id: done.id } })
                  }
                />
              </View>
            </View>
          </Notice>
        )}

        <Block title="Товар">
          <ScanField
            onScan={findAndAdd}
            placeholder="Штрихкод или название"
            cameraTitle="Касса"
            camera={camera}
          />
          {results.map((r) => (
            <VariantRow
              key={r.variant_id}
              item={r}
              showCost={showCost}
              testID={`pos-pick-${r.variant_id}`}
              onPress={() => {
                setResults([]);
                addItem(r);
              }}
            />
          ))}
        </Block>

        <Block
          title="Чек"
          right={
            lines.length > 0 ? (
              <Button
                small
                kind="ghost"
                title="Очистить"
                testID="pos-clear"
                onPress={() => {
                  // A slip must not wipe a receipt being rung up: with more than one line, ask.
                  if (lines.length < 2) return reset();
                  void confirm(
                    "Очистить чек?",
                    `Все позиции (${lines.length}), покупатель, скидка и комментарий будут удалены.`,
                    "Очистить",
                  ).then((ok) => ok && reset());
                }}
              />
            ) : undefined
          }
        >
          {owner && (
            <View style={styles.switchRow}>
              <Txt style={{ fontSize: 13, color: colors.muted }}>Показать себестоимость</Txt>
              <Switch
                value={costOn}
                onValueChange={(v) => {
                  setCostOn(v);
                  void prefs.set(SHOW_COST_KEY, v);
                }}
                trackColor={{ true: colors.gold, false: colors.line }}
                thumbColor={colors.white}
                accessibilityLabel="Показать себестоимость"
              />
            </View>
          )}
          {lines.length === 0 ? (
            <Muted style={{ textAlign: "center", paddingVertical: 12 }}>
              Отсканируйте штрихкод или найдите товар по названию — он появится здесь.
            </Muted>
          ) : (
            lines.map((l) => {
              const q = quoteLine.get(l.item.variant_id);
              const discount = Number(l.discount.replace(",", ".")) || 0;
              return (
                <View
                  key={l.item.variant_id}
                  style={styles.line}
                  testID={`pos-line-${l.item.variant_id}`}
                >
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <ProductImage
                      uri={l.item.image_url}
                      seed={l.item.product_id}
                      style={styles.thumb}
                      iconSize={18}
                    />
                    <View style={{ flex: 1 }}>
                      <Muted style={{ fontSize: 11 }}>{l.item.brand_name}</Muted>
                      <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
                        {itemLabel(
                          l.item.product_name,
                          l.item.volume_ml,
                          l.item.is_tester,
                          l.item.option,
                          l.item.is_decant,
                        )}
                      </Txt>
                      <Txt
                        style={{
                          fontSize: 12,
                          color: q && !q.available ? colors.danger : colors.muted,
                        }}
                      >
                        На складе: {q?.stock ?? l.item.stock} шт.
                        {l.item.sku ? ` · ${l.item.sku}` : ""}
                      </Txt>
                      {showCost && q && (
                        <Txt
                          style={{
                            fontSize: 12,
                            color:
                              q.cost_price !== null && q.line_total < q.cost_price * q.quantity
                                ? colors.danger
                                : colors.muted,
                          }}
                        >
                          {q.cost_price === null
                            ? "Себестоимость не указана"
                            : `Себест. ${tenge(q.cost_price)} · ${marginText(q.line_total, q.cost_price * q.quantity)}`}
                        </Txt>
                      )}
                    </View>
                    <Pressable
                      accessibilityLabel="Убрать из чека"
                      hitSlop={8}
                      onPress={() => remove(l.item.variant_id)}
                    >
                      <Ionicons name="trash-outline" size={18} color={colors.muted} />
                    </Pressable>
                  </View>
                  <View style={styles.lineControls}>
                    <QuantityStepper
                      value={l.quantity}
                      onChange={(n) =>
                        update(l.item.variant_id, {
                          quantity: Math.min(n, Math.max(q?.stock ?? l.item.stock, 1)),
                        })
                      }
                    />
                    <View style={styles.discount}>
                      <Muted style={{ fontSize: 12 }}>Скидка</Muted>
                      <TextInput
                        inputAccessoryViewButtonLabel={KEYBOARD_DONE}
                        value={l.discount}
                        onChangeText={(t) =>
                          update(l.item.variant_id, { discount: t.replace(/[^\d.,]/g, "") })
                        }
                        keyboardType="decimal-pad"
                        placeholder="0"
                        placeholderTextColor={colors.muted}
                        style={[
                          styles.discountInput,
                          discount > maxDiscount && { borderColor: colors.danger },
                        ]}
                        accessibilityLabel="Скидка, %"
                      />
                      <Muted style={{ fontSize: 12 }}>%</Muted>
                    </View>
                    <View style={{ marginLeft: "auto", alignItems: "flex-end" }}>
                      <Txt style={{ fontFamily: fonts.sansBold }}>{tenge(q?.line_total)}</Txt>
                      {q && q.unit_price < q.list_price && (
                        <Muted style={{ fontSize: 11, textDecorationLine: "line-through" }}>
                          {tenge(q.list_price * q.quantity)}
                        </Muted>
                      )}
                      {q?.promotion_title && (
                        <Txt style={{ fontSize: 11, color: colors.gold }}>
                          Акция «{q.promotion_title}»
                        </Txt>
                      )}
                    </View>
                  </View>
                </View>
              );
            })
          )}
        </Block>

        <Block>
          <Txt style={styles.label}>Цена</Txt>
          <View style={styles.chips}>
            <Chip
              label={`Авто${quote && tier === "" ? ` (${TIER_LABELS[quote.price_tier].toLowerCase()})` : ""}`}
              active={tier === ""}
              onPress={() => setTier("")}
            />
            {/* A level above the customer's own is a discount past the cap: the owner's call
                («Авто» is the customer's level). */}
            {TIERS.filter((t) => owner || t === "retail").map((t) => (
              <Chip
                key={t}
                label={t === "retail" ? "Розница" : t === "wholesale" ? "Опт" : "Кр. опт"}
                active={tier === t}
                onPress={() => setTier(t)}
              />
            ))}
          </View>
          <Txt style={styles.label}>Оплата</Txt>
          <View style={styles.chips}>
            {PAYMENTS.map((p) => (
              <Chip
                key={p}
                label={PAYMENT_LABELS[p]}
                active={payment === p}
                onPress={() => setPayment(p)}
              />
            ))}
          </View>
        </Block>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: more }}
          disabled={filled}
          onPress={() => setMoreOpen(!moreOpen)}
          style={styles.more}
          testID="pos-more"
        >
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
            Ещё: покупатель и скидка
            {filled ? <Txt style={{ color: colors.gold }}> · заполнено</Txt> : null}
          </Txt>
          {!filled && (
            <Ionicons name={more ? "chevron-up" : "chevron-down"} size={18} color={colors.muted} />
          )}
        </Pressable>
        {more && (
          <>
            <CustomerPicker customer={customer} onChange={setCustomer} />
            <Block>
              {!customer && (
                <>
                  <Field
                    label="Имя покупателя (необязательно)"
                    value={customerName}
                    onChangeText={setCustomerName}
                  />
                  <Field
                    label="Телефон (необязательно)"
                    hint="Чтобы отправить чек в WhatsApp после продажи"
                    value={customerPhone}
                    onChangeText={(t) => setCustomerPhone(formatPhone(t))}
                    keyboardType="phone-pad"
                  />
                </>
              )}
              <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
                <Field
                  label={`Скидка на весь чек (до ${maxDiscount}%)`}
                  value={discountAll}
                  onChangeText={(t) => setDiscountAll(t.replace(/[^\d.,]/g, ""))}
                  keyboardType="decimal-pad"
                  placeholder="0"
                  style={{ flex: 1 }}
                />
                <Button
                  small
                  kind="outline"
                  title="Применить"
                  disabled={lines.length === 0}
                  style={{ minHeight: 48 }}
                  onPress={() =>
                    commit(linesRef.current.map((l) => ({ ...l, discount: discountAll })))
                  }
                />
              </View>
              <Field label="Комментарий" value={comment} onChangeText={setComment} />
              <Field
                label="№ фискального чека (необязательно)"
                value={fiscal}
                onChangeText={setFiscal}
                maxLength={64}
              />
            </Block>
          </>
        )}

        <Block style={fresh || lines.length === 0 ? undefined : { opacity: 0.6 }}>
          <KV label="По прайсу" value={tenge(quote?.subtotal ?? 0)} />
          {!!quote?.discount_total && (
            <KV label="Скидка" value={`−${tenge(quote.discount_total)}`} color={colors.ok} />
          )}
          {showCost && costed.length > 0 && (
            <Muted style={{ fontSize: 12, textAlign: "right" }}>
              Себестоимость {tenge(costedCost)} · {marginText(costedTotal, costedCost)}
              {uncosted > 0 ? ` · у ${uncosted} поз. нет себестоимости` : ""}
            </Muted>
          )}
          {quote && quote.errors.length > 0 && lines.length > 0 && (
            <Notice tone="error">{quote.errors.join("\n")}</Notice>
          )}
          {payment === "cash" && lines.length > 0 && (
            <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10 }}>
              <Field
                label="Получено наличными"
                value={received}
                onChangeText={(t) => setReceived(t.replace(/[^\d\s.,]/g, ""))}
                keyboardType="decimal-pad"
                placeholder={String(quote?.total ?? "")}
                style={{ flex: 1 }}
                testID="pos-received"
              />
              {change && (
                <Txt
                  style={{
                    fontFamily: fonts.sansBold,
                    fontSize: 16,
                    paddingBottom: 12,
                    color: "short" in change ? colors.danger : colors.ink,
                  }}
                  testID="pos-change"
                >
                  {"short" in change
                    ? `Не хватает ${tenge(change.short)}`
                    : `Сдача ${tenge(change.change)}`}
                </Txt>
              )}
            </View>
          )}
          <Muted style={{ fontSize: 12, textAlign: "center" }}>
            Остатки спишутся сразу. Фискальный чек пробейте на кассе.
          </Muted>
        </Block>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: shiftOpen }}
          onPress={() => setShiftOpen(!shiftOpen)}
          style={styles.more}
          testID="pos-shift"
        >
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>Итоги смены</Txt>
          <Ionicons
            name={shiftOpen ? "chevron-up" : "chevron-down"}
            size={18}
            color={colors.muted}
          />
        </Pressable>
        {shiftOpen && <Shift owner={owner} />}
      </ScrollView>
      {/* Pinned at the bottom: the sum to pay and «Провести» stay in sight however long the
          receipt, beside the camera. */}
      <View style={styles.dock}>
        {error && <Notice tone="error">{error}</Notice>}
        {quoteError && (
          <Txt style={{ fontSize: 12, color: colors.danger }}>Чек не посчитан: {quoteError}</Txt>
        )}
        {done && lines.length === 0 && (
          <Txt style={{ fontSize: 13, color: colors.ok }}>
            Продажа № {done.id} проведена на {tenge(done.total_amount)}
          </Txt>
        )}
        {lines.length > 0 && !!quote?.errors.length && (
          <Txt style={{ fontSize: 12, color: colors.danger }}>
            Исправьте ошибки в чеке: они выше, над итогом
          </Txt>
        )}
        <View style={styles.dockTotal}>
          <Txt style={styles.dockLabel}>К оплате</Txt>
          <Txt
            style={[styles.totalText, !fresh && lines.length > 0 && { opacity: 0.5 }]}
            testID="pos-total"
          >
            {tenge(quote?.total ?? 0)}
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
            testID="pos-submit"
            title={busy ? "Проводим…" : "Провести продажу"}
            loading={busy}
            disabled={!fresh || !quote?.can_submit || lines.length === 0}
            onPress={() => void submit()}
            style={[styles.dockButton, { flex: 1 }]}
          />
        </View>
      </View>
    </KeyboardAvoid>
  );
}

/** «Итоги смены»: a day's store sales and the refunds given that day (site orders' too: a parcel
 * brought back is paid from the drawer) by payment method; the owner also sees everyone's. */
function Shift({ owner }: { owner: boolean }) {
  const [day, setDay] = useState("");
  const summary = useApi<StoreSummary>(
    "/admin/store/summary",
    { date: day || undefined },
    { keepPrevious: true },
  );
  const d = summary.data;
  return (
    <Block title="Итоги смены">
      <DatePicker label="День" value={day || d?.date || ""} onChange={setDay} clearable={false} />
      {summary.error && <Notice tone="error">{summary.error.message}</Notice>}
      {d && (
        <>
          <ShiftLines title={owner ? "Мои продажи" : "Ваши продажи"} summary={d.mine} />
          {d.everyone && <ShiftLines title="Все кассиры" summary={d.everyone} />}
        </>
      )}
      <Button
        small
        kind="ghost"
        title="Обновить"
        style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
        onPress={() => void summary.refetch()}
      />
    </Block>
  );
}

function ShiftLines({ title, summary }: { title: string; summary: ShiftSummary }) {
  return (
    <View style={{ gap: 4 }}>
      <Txt style={{ fontFamily: fonts.sansSemi }}>
        {title} · {summary.sales} прод.
      </Txt>
      {summary.by_payment.length === 0 ? (
        <Muted style={{ fontSize: 13 }}>Продаж и возвратов нет</Muted>
      ) : (
        <>
          {summary.by_payment.map((p) => (
            <KV
              key={p.method ?? "none"}
              label={`${p.method ? PAYMENT_LABELS[p.method] : "Не указано"}${p.refunds_total ? ` · возвраты −${tenge(p.refunds_total)}` : ""}`}
              value={tenge(p.net_total)}
            />
          ))}
          <KV label="Всего" value={tenge(summary.net_total)} strong />
          {(summary.online_refunds_total ?? 0) > 0 && (
            <Muted style={{ fontSize: 12 }}>
              В возвратах — {tenge(summary.online_refunds_total ?? 0)} по заказам с сайта и из
              приложения ({summary.online_refunds} шт.)
            </Muted>
          )}
          {(summary.online_payments_total ?? 0) > 0 && (
            <Muted style={{ fontSize: 12 }}>
              В продажах — {tenge(summary.online_payments_total ?? 0)} оплат заказов с сайта, из
              приложения и WhatsApp ({summary.online_payments} шт.)
            </Muted>
          )}
        </>
      )}
    </View>
  );
}

/** Link the sale to a customer: a wholesale customer gets their price, the sale goes to their history. */
function CustomerPicker({
  customer,
  onChange,
}: {
  customer: AdminUser | null;
  onChange: (u: AdminUser | null) => void;
}) {
  const [q, setQ] = useState("");
  // The server finds a customer from 3 characters on (a cashier gets no list of everyone).
  const { data } = useApi<Page<AdminUser>>(q.trim().length >= 3 ? "/admin/users" : null, {
    q,
    page_size: 6,
  });
  if (customer) {
    return (
      <Block
        title="Покупатель"
        right={<Button small kind="ghost" title="Убрать" onPress={() => onChange(null)} />}
      >
        <Txt style={{ fontFamily: fonts.sansSemi }}>{customer.full_name ?? customer.email}</Txt>
        <Muted style={{ fontSize: 12 }}>
          {customer.email}
          {customer.phone ? ` · ${customer.phone}` : ""}
        </Muted>
        <Pill tone="gold" label={ROLE_LABELS[customer.role]} />
      </Block>
    );
  }
  return (
    <Block title="Покупатель">
      <SearchBox value={q} onChange={setQ} placeholder="Телефон, email, имя или компания" />
      <Muted style={{ fontSize: 12 }}>
        Необязательно. Для оптового клиента подставится его цена, продажа попадёт в его историю.
      </Muted>
      {q.trim().length >= 3 &&
        data?.items.map((u) => (
          <Pressable
            key={u.id}
            accessibilityRole="button"
            onPress={() => {
              onChange(u);
              setQ("");
            }}
            style={({ pressed }) => [
              styles.userRow,
              pressed && { backgroundColor: colors.goldSoft },
            ]}
          >
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{u.full_name ?? u.email}</Txt>
            <Muted style={{ fontSize: 12 }}>
              {u.email}
              {u.phone ? ` · ${u.phone}` : ""} · {ROLE_LABELS[u.role]}
            </Muted>
          </Pressable>
        ))}
    </Block>
  );
}

const styles = StyleSheet.create({
  more: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  line: {
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  lineControls: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  thumb: { width: 52, height: 52, borderRadius: radius.sm, overflow: "hidden" },
  discount: { flexDirection: "row", alignItems: "center", gap: 4 },
  discountInput: {
    width: 56,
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
  label: { fontFamily: fonts.sansSemi, fontSize: 12, color: colors.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  totalText: { fontFamily: fonts.sansBold, fontSize: 20 },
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
  userRow: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
    backgroundColor: colors.white,
  },
});
