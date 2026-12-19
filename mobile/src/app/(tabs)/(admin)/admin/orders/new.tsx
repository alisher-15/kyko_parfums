import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { CustomerPicker } from "@/components/admin/customer-picker";
import { AdminScreen, Block, KV, VariantRow } from "@/components/admin/kit";
import { ScanField, type ScanResult } from "@/components/admin/scan";
import { ProductImage, QuantityStepper } from "@/components/product";
import { Button, Chip, Field, KeyboardAvoid, Muted, Notice, Txt } from "@/components/ui";
import type { AdminOrder, AdminUser, TakenVia, VariantSearchItem } from "@/lib/admin-types";
import { ApiError, api, errorText, newNonce, requestKey } from "@/lib/api";
import {
  ROLE_LABELS,
  TAKEN_VIA_LABELS,
  TIER_LABELS,
  formatPhone,
  itemLabel,
  tenge,
} from "@/lib/format";
import {
  TAKEN_VIA,
  addLine,
  buyerReady,
  lineQuantity,
  shortOf,
  type NewOrderLine,
} from "@/lib/new-order";
import { MAX_LINE_QTY } from "@/lib/order-edit";
import type { Quote } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

type Line = NewOrderLine<VariantSearchItem>;

export default function NewOrderScreen() {
  return (
    // Takes money like the till: the owner's and the cashiers' (the API refuses the warehouse).
    <AdminScreen title="Новый заказ" area="till">
      <NewOrder />
    </AdminScreen>
  );
}

/**
 * «Новый заказ» (the site's /admin/orders/new): an order a customer made in WhatsApp, Instagram
 * or by phone, entered by the owner or a cashier (POST /admin/orders). The server prices it as
 * the customer's own checkout would (their role, today's promotions; a guest pays retail) and
 * takes the stock the same way: what the shop lacks goes into a backorder. The order starts
 * «Новый», like a site order; its payment is marked on the order's screen.
 */
function NewOrder() {
  const queryClient = useQueryClient();
  const [customer, setCustomer] = useState<AdminUser | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [via, setVia] = useState<TakenVia>("whatsapp");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const linesRef = useRef<Line[]>([]);
  const [results, setResults] = useState<VariantSearchItem[]>([]);
  const [quoted, setQuoted] = useState<{ key: string; quote: Quote } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  // Bumped to ask for the prices again with the form unchanged: after the server refused the
  // order (the sum or the range changed meanwhile) and by «Повторить» when the quote failed.
  const [requote, setRequote] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // This form's order: a retry after a lost answer sends the same key, and the server places the
  // order once (`request_key`).
  const nonce = useRef<string | null>(null);

  const items = lines.map((l) => ({ variant_id: l.item.variant_id, quantity: l.quantity }));
  const quoteKey = JSON.stringify([customer?.id ?? null, items, requote]);
  const quote = quoted?.quote ?? null;
  const fresh = quoted?.key === quoteKey;

  // The customer's prices, worked out by the server (a moment after each change).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const [customer_id, its] = JSON.parse(quoteKey);
      setQuoteError(null);
      api<Quote>("/admin/orders/quote", { body: { customer_id, items: its } })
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

  /** A found volume goes to the order; the scan's result offers −/+ and undo. */
  const add = (item: VariantSearchItem): ScanResult => {
    const before = linesRef.current;
    const was = before.find((l) => l.item.variant_id === item.variant_id)?.quantity ?? 0;
    commit(addLine(before, item, MAX_LINE_QTY));
    const setQty = (n: number) =>
      commit(
        linesRef.current.map((l) =>
          l.item.variant_id === item.variant_id
            ? { ...l, quantity: lineQuantity(n, MAX_LINE_QTY) }
            : l,
        ),
      );
    return {
      ok: true,
      title: `${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`,
      detail: "Добавлено в заказ",
      quantity: {
        label: "В заказе, шт.",
        value: lineQuantity(was + 1, MAX_LINE_QTY),
        min: 1,
        set: async (n) => {
          setQty(n);
          return lineQuantity(n, MAX_LINE_QTY);
        },
      },
      undo: async () => {
        if (was > 0) setQty(was);
        else commit(linesRef.current.filter((l) => l.item.variant_id !== item.variant_id));
      },
    };
  };

  /** A barcode first; otherwise a search by name, brand or SKU, where a single hit is added. */
  const findAndAdd = async (term: string): Promise<ScanResult> => {
    try {
      const item = await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(term)}`);
      setResults([]);
      return add(item);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    const found = await api<VariantSearchItem[]>("/admin/store/variants", { query: { q: term } });
    if (found.length === 1) {
      setResults([]);
      return add(found[0]);
    }
    setResults(found);
    return found.length
      ? { ok: false, title: "Найдено несколько товаров", detail: "Выберите нужный в списке ниже" }
      : { ok: false, title: `Не найдено: ${term}` };
  };

  const priced = new Map(quote?.lines.map((l) => [l.variant_id, l]));
  const unavailable = new Set(fresh ? quote?.unavailable_variant_ids : []);
  const guestOk = buyerReady(!!customer, name, phone);
  const canSubmit =
    lines.length > 0 && fresh && !!quote && unavailable.size === 0 && guestOk && !busy;

  const submit = async () => {
    if (!quote || !canSubmit) return;
    nonce.current ??= newNonce();
    const body = {
      customer_id: customer?.id ?? null,
      contact_name: name.trim() || null,
      contact_phone: phone.trim() || null,
      delivery_city: city.trim() || null,
      delivery_address: address.trim() || null,
      items,
      taken_via: via,
      admin_note: note.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const order = await api<AdminOrder>("/admin/orders", {
        body: {
          ...body,
          // The sum shown: an order that came to another total is refused, not placed.
          expected_total: quote.total,
          request_key: requestKey(nonce.current, body),
        },
      });
      void queryClient.invalidateQueries({ queryKey: ["/admin/orders"] });
      void queryClient.invalidateQueries({ queryKey: ["/admin/orders/counts"] });
      void queryClient.invalidateQueries({ queryKey: ["/admin/stats"] });
      // The form is done: Back from the order leads to the list, not to a filled form.
      router.replace({ pathname: "/admin/orders/[id]", params: { id: order.id } });
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      // The sum changed or a volume left the range while the form was open: the shown prices
      // are old. Ask again, so the button waits for the new ones and the next press can go.
      if (e instanceof ApiError && e.status === 409) setRequote((n) => n + 1);
    }
  };

  return (
    <KeyboardAvoid>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14 }}
        keyboardShouldPersistTaps="handled"
      >
        <Muted style={{ fontSize: 13 }}>
          Заказ, который покупатель сделал в WhatsApp, Instagram или по телефону. Цены считаются как
          при заказе на сайте: по уровню покупателя и идущим акциям, без регистрации — розница. Чего
          нет на складе, уйдёт под заказ. Оплату отметьте в заказе, когда покупатель заплатит.
        </Muted>

        <Block title="Откуда заказ">
          <View style={styles.chips}>
            {TAKEN_VIA.map((v) => (
              <Chip
                key={v}
                label={TAKEN_VIA_LABELS[v]}
                active={via === v}
                onPress={() => setVia(v)}
              />
            ))}
          </View>
        </Block>

        <CustomerPicker
          customer={customer}
          onChange={setCustomer}
          customersOnly
          hint="Найдите покупателя с аккаунтом: заказ попадёт в его кабинет, оптовику — его цены. Без аккаунта впишите имя и телефон ниже."
        />

        <Block>
          <Field
            label={`Имя${customer ? " (если другое)" : ""}`}
            value={name}
            onChangeText={setName}
            testID="new-order-name"
          />
          <Field
            label={`Телефон${customer ? " (если другой)" : ""}`}
            value={phone}
            onChangeText={(t) => setPhone(formatPhone(t))}
            keyboardType="phone-pad"
            placeholder="+7 700 123 45 67"
            testID="new-order-phone"
          />
          <Field label="Город" value={city} onChangeText={setCity} />
          <Field label="Адрес доставки" value={address} onChangeText={setAddress} />
        </Block>

        <Block title="Товары">
          <ScanField
            onScan={findAndAdd}
            placeholder="Название, бренд, артикул или штрихкод"
            cameraTitle="Новый заказ"
          />
          {results.map((r) => (
            <VariantRow
              key={r.variant_id}
              item={r}
              testID={`new-order-pick-${r.variant_id}`}
              onPress={() => {
                setResults([]);
                add(r);
              }}
            />
          ))}
          {lines.length === 0 ? (
            <Muted style={{ textAlign: "center", paddingVertical: 8 }}>
              Найдите товар по названию или отсканируйте штрихкод — он появится здесь.
            </Muted>
          ) : (
            lines.map((l) => {
              const p = priced.get(l.item.variant_id);
              const short = shortOf(l.quantity, l.item.stock);
              return (
                <View
                  key={l.item.variant_id}
                  style={styles.line}
                  testID={`new-order-line-${l.item.variant_id}`}
                >
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <ProductImage
                      uri={l.item.image_url}
                      seed={l.item.product_id}
                      style={styles.thumb}
                      iconSize={18}
                    />
                    <View style={{ flex: 1, gap: 2 }}>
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
                      <Muted style={{ fontSize: 12 }}>
                        {p ? `${tenge(p.unit_price)} за шт.` : "…"}
                        {p?.promotion_title ? ` · акция «${p.promotion_title}»` : ""}
                      </Muted>
                      {short > 0 && (
                        <Txt style={{ fontSize: 12, color: colors.warn }}>
                          На складе {Math.max(l.item.stock, 0)} шт., {short} уйдёт под заказ
                        </Txt>
                      )}
                      {unavailable.has(l.item.variant_id) && (
                        <Txt style={{ fontSize: 12, color: colors.danger }}>
                          Не продаётся на сайте — уберите из заказа
                        </Txt>
                      )}
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Убрать из заказа"
                      hitSlop={8}
                      onPress={() =>
                        commit(
                          linesRef.current.filter((x) => x.item.variant_id !== l.item.variant_id),
                        )
                      }
                    >
                      <Ionicons name="trash-outline" size={18} color={colors.muted} />
                    </Pressable>
                  </View>
                  <View style={styles.lineControls}>
                    <QuantityStepper
                      value={l.quantity}
                      onChange={(n) =>
                        commit(
                          linesRef.current.map((x) =>
                            x.item.variant_id === l.item.variant_id
                              ? { ...x, quantity: lineQuantity(n, MAX_LINE_QTY) }
                              : x,
                          ),
                        )
                      }
                    />
                    <Txt style={{ marginLeft: "auto", fontFamily: fonts.sansBold }}>
                      {p ? tenge(p.line_total) : ""}
                    </Txt>
                  </View>
                </View>
              );
            })
          )}
        </Block>

        <Block>
          <Field
            label="Заметка менеджера (покупатель её не видит)"
            value={note}
            onChangeText={setNote}
            placeholder="Оплатит Kaspi, доставка завтра после 18:00…"
            multiline
          />
        </Block>

        {lines.length > 0 && (
          <Block style={fresh ? undefined : { opacity: 0.6 }}>
            {customer && (
              <Muted style={{ fontSize: 13 }}>
                {customer.full_name ?? customer.email} · {ROLE_LABELS[customer.role]}
              </Muted>
            )}
            {quote?.price_tier && (
              <Muted style={{ fontSize: 13 }}>Цены: {TIER_LABELS[quote.price_tier]}</Muted>
            )}
            {!!quote?.savings && (
              <KV label="Скидка от розницы" value={`−${tenge(quote.savings)}`} color={colors.ok} />
            )}
          </Block>
        )}
      </ScrollView>
      {/* Pinned at the bottom: the sum and «Оформить заказ» stay in sight on a long order. */}
      <View style={styles.dock}>
        {error && <Notice tone="error">{error}</Notice>}
        {quoteError && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Txt style={{ flex: 1, fontSize: 12, color: colors.danger }}>
              Цены не посчитались: {quoteError}
            </Txt>
            <Button small kind="ghost" title="Повторить" onPress={() => setRequote((n) => n + 1)} />
          </View>
        )}
        {!guestOk && lines.length > 0 && (
          <Muted style={{ fontSize: 12 }}>
            Выберите покупателя или впишите имя и телефон полностью.
          </Muted>
        )}
        <View style={styles.dockTotal}>
          <Txt style={styles.dockLabel}>Итого</Txt>
          <Txt
            style={[styles.totalText, !fresh && lines.length > 0 && { opacity: 0.5 }]}
            testID="new-order-total"
          >
            {tenge(quote?.total ?? 0)}
          </Txt>
        </View>
        <Button
          testID="new-order-submit"
          title={busy ? "Оформляем…" : "Оформить заказ"}
          loading={busy}
          disabled={!canSubmit}
          onPress={() => void submit()}
          style={styles.dockButton}
        />
      </View>
    </KeyboardAvoid>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  line: {
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  lineControls: { flexDirection: "row", alignItems: "center", gap: 10 },
  thumb: { width: 52, height: 52, borderRadius: radius.sm, overflow: "hidden" },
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
});
