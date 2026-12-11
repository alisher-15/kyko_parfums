import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Consent, QuoteHints, TengeNote } from "@/components/shop";
import {
  Button,
  Card,
  EmptyState,
  Field,
  Loader,
  Muted,
  Notice,
  Title,
  noticeTones,
  Txt,
} from "@/components/ui";
import { orderOrigin } from "@/lib/analytics";
import { ApiError, api, errorText, newNonce, onSignedOut, requestKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { useCurrency } from "@/lib/currency";
import { formatPhone, itemLabel } from "@/lib/format";
import { isEmail, isKzPhone, phoneOk } from "@/lib/messages";
import { useQuote } from "@/lib/queries";
import { rememberGuestOrder } from "@/lib/guest-orders";
import type { Order } from "@/lib/types";
import { colors, fonts } from "@/theme";

// The fields that must be filled, in the order they stand on the screen.
const REQUIRED = ["contact_name", "contact_phone", "delivery_city", "delivery_address"] as const;
type Required = (typeof REQUIRED)[number];
const REQUIRED_HINTS: Record<Required, string> = {
  contact_name: "Укажите имя",
  contact_phone: "Нужен номер полностью: +7 и 10 цифр",
  delivery_city: "Укажите город",
  delivery_address: "Укажите адрес",
};

type Form = {
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  delivery_city: string;
  delivery_address: string;
  comment: string;
};

// What was typed outlives the screen while the app runs: a session that ends sends the customer
// to log in, and the form comes back as it was. Cleared once the order is placed.
let draft: Partial<Form> = {};
function clearDraft() {
  draft = {};
}
// The server ended the session (a password change, expiry), not a logout: the login prompt says
// that nothing was sent.
let sessionEnded = false;
onSignedOut(() => {
  sessionEnded = true;
});

export default function CheckoutScreen() {
  const { user } = useAuth();
  const { items, clear, ready } = useCart();
  const quote = useQuote(items);
  const { money } = useCurrency();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Form>(() => ({
    contact_name: user?.full_name ?? "",
    // A Kazakhstan number shown as the form formats it; any other saved number as it is.
    contact_phone:
      user?.phone && isKzPhone(user.phone) ? formatPhone(user.phone) : (user?.phone ?? ""),
    // A login like "admin" is not a deliverable address: don't prefill it into the email field.
    contact_email: user?.email.includes("@") ? user.email : "",
    delivery_city: "",
    delivery_address: "",
    comment: "",
    ...Object.fromEntries(Object.entries(draft).filter(([, v]) => v)),
  }));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [consent, setConsent] = useState(false);
  // A field's hint shows once the person has left it, or pressed «Подтвердить» with it empty.
  const [left, setLeft] = useState<Set<Required>>(() => new Set());
  const [tried, setTried] = useState(false);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const fieldY = useRef<Partial<Record<Required | "contact_email" | "consent", number>>>({});
  // This checkout's key: pressing again after a lost answer returns the order already placed.
  const nonce = useRef<string | null>(null);
  useEffect(() => {
    if (user) sessionEnded = false;
  }, [user]);

  if (!ready) return <Loader />;
  if (items.length === 0) {
    return (
      <EmptyState
        icon="bag-outline"
        title="Корзина пуста"
        action={<Button title="В каталог" onPress={() => router.navigate("/catalog")} />}
      />
    );
  }

  const set = (key: keyof Form) => (value: string) =>
    setForm((f) => {
      const next = { ...f, [key]: value };
      draft = next;
      return next;
    });
  const empty: Record<Required, boolean> = {
    contact_name: !form.contact_name.trim(),
    // The manager calls back on this number: the whole of it (+7 and ten digits), or the one
    // saved in the profile as it is.
    contact_phone: !phoneOk(form.contact_phone, user?.phone),
    delivery_city: !form.delivery_city.trim(),
    delivery_address: !form.delivery_address.trim(),
  };
  const missing = REQUIRED.some((k) => empty[k]);
  const flagged = (key: Required) => empty[key] && (tried || left.has(key));
  /** The props that mark a required field: its hint once it needs one, and where it stands. */
  const required = (key: Required) => ({
    invalid: flagged(key),
    hint: flagged(key) ? REQUIRED_HINTS[key] : undefined,
    onBlur: () => setLeft((s) => (s.has(key) ? s : new Set(s).add(key))),
  });
  // Where each field stands in the form, to scroll to the first one that needs fixing.
  const place = (key: Required | "contact_email" | "consent", e: LayoutChangeEvent) => {
    fieldY.current[key] = e.nativeEvent.layout.y;
  };
  // Checked here, so the person reads a Russian hint instead of the server's English one.
  const badEmail = !!form.contact_email.trim() && !isEmail(form.contact_email);
  const q = quote.data;
  // The sum couldn't be worked out (no connection, the shop restarting): say so and offer a retry,
  // or the button just stays grey with no reason given.
  const quoteFailed = !!quote.error && !q;

  // The button stays live while the form is incomplete: a press marks what is missing and scrolls
  // to the first such field, instead of a grey button with the reason far below.
  const confirmOrder = () => {
    if (missing || badEmail || !consent) {
      setTried(true);
      AccessibilityInfo.announceForAccessibility("Заполните отмеченные поля");
      const first = missing
        ? REQUIRED.find((k) => empty[k])
        : badEmail
          ? ("contact_email" as const)
          : ("consent" as const);
      const y = first ? fieldY.current[first] : undefined;
      if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
      return;
    }
    void submit();
  };

  const submit = async () => {
    setError(null);
    setSubmitting(true);
    nonce.current ??= newNonce();
    const lines = items.map((i) => ({ variant_id: i.variantId, quantity: i.quantity }));
    try {
      // A guest's order comes back with the secret key of its page.
      const order = await api<Order & { guest_key?: string | null }>("/orders", {
        body: {
          contact_name: form.contact_name.trim(),
          contact_phone: form.contact_phone.trim(),
          contact_email: form.contact_email.trim() || null,
          delivery_city: form.delivery_city.trim(),
          delivery_address: form.delivery_address.trim(),
          comment: form.comment.trim() || null,
          items: lines,
          request_key: requestKey(nonce.current, lines),
          // Where the order came from, for «Аналитика»: the platform and the app's version.
          ...orderOrigin(),
        },
      });
      clear();
      clearDraft();
      void queryClient.invalidateQueries({ queryKey: ["/orders"] });
      router.dismissAll();
      if (order.guest_key) {
        await rememberGuestOrder({
          id: order.id,
          key: order.guest_key,
          total: order.total_amount,
          created_at: order.created_at,
        });
        router.push({
          pathname: "/orders/[id]",
          params: { id: order.id, key: order.guest_key, created: "1" },
        });
      } else {
        router.push({ pathname: "/orders/[id]", params: { id: order.id, created: "1" } });
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? `${err.message}. Вернитесь в корзину и проверьте количество.`
          : errorText(err),
      );
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ padding: 16, gap: 16 }}
        keyboardShouldPersistTaps="handled"
      >
        {!user && (
          <Notice tone={sessionEnded ? "warn" : undefined}>
            <View style={{ gap: 10 }}>
              <Txt
                style={{
                  fontSize: 14,
                  lineHeight: 20,
                  // The colours of a plain Notice of this tone.
                  color: noticeTones[sessionEnded ? "warn" : "info"].fg,
                }}
              >
                {sessionEnded
                  ? "Вход истёк, заказ не отправлен. Можно оформить его без регистрации по розничным ценам или войти снова — данные формы сохранены."
                  : "Можно без регистрации — по розничным ценам. Войдите, чтобы заказ сохранился в кабинете, применились ваши цены и приходили уведомления о статусе."}
              </Txt>
              <Button
                kind="outline"
                small
                title="Войти"
                onPress={() => router.push({ pathname: "/login", params: { next: "/checkout" } })}
                style={{ alignSelf: "flex-start" }}
              />
            </View>
          </Notice>
        )}
        <Title style={styles.h2}>Контакты</Title>
        <View onLayout={(e) => place("contact_name", e)}>
          <Field
            label="Имя и фамилия"
            value={form.contact_name}
            onChangeText={set("contact_name")}
            autoComplete="name"
            textContentType="name"
            {...required("contact_name")}
          />
        </View>
        <View onLayout={(e) => place("contact_phone", e)}>
          <Field
            label="Телефон"
            value={form.contact_phone}
            onChangeText={(t) => set("contact_phone")(formatPhone(t))}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            placeholder="+7 ___ ___ __ __"
            {...required("contact_phone")}
          />
        </View>
        <View onLayout={(e) => place("contact_email", e)}>
          <Field
            label="Email (необязательно)"
            value={form.contact_email}
            onChangeText={set("contact_email")}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            invalid={badEmail}
            hint={badEmail ? "Проверьте email: адрес написан с ошибкой" : undefined}
          />
        </View>

        <Title style={[styles.h2, { marginTop: 8 }]}>Доставка</Title>
        <View onLayout={(e) => place("delivery_city", e)}>
          <Field
            label="Город"
            value={form.delivery_city}
            onChangeText={set("delivery_city")}
            placeholder="Например, Алматы"
            {...required("delivery_city")}
          />
        </View>
        <View onLayout={(e) => place("delivery_address", e)}>
          <Field
            label="Адрес"
            value={form.delivery_address}
            onChangeText={set("delivery_address")}
            placeholder="Улица, дом, квартира / офис"
            autoComplete="street-address"
            {...required("delivery_address")}
          />
        </View>
        <Field
          label="Комментарий к заказу"
          value={form.comment}
          onChangeText={set("comment")}
          multiline
        />

        <Notice>
          Онлайн-оплаты пока нет: после оформления менеджер свяжется с вами, подтвердит наличие и
          срок доставки. Оплата — по факту получения или переводом.
        </Notice>

        {q && <QuoteHints quote={q} />}

        <Card style={{ gap: 8 }}>
          <Title style={{ fontSize: 22 }}>Ваш заказ</Title>
          {q?.lines.map((l) => (
            <View
              key={l.variant_id}
              style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
            >
              <Txt style={{ flex: 1, fontSize: 14 }}>
                {l.brand_name}{" "}
                {itemLabel(l.product_name, l.volume_ml, l.is_tester, l.option, l.is_decant)} ×{" "}
                {l.quantity}
              </Txt>
              <Txt style={{ fontSize: 14, fontFamily: fonts.sansSemi }}>{money(l.line_total)}</Txt>
            </View>
          ))}
          {!!q?.savings && q.savings > 0 && (
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Txt style={{ fontSize: 14, color: colors.ok }}>Выгода</Txt>
              <Txt style={{ fontSize: 14, color: colors.ok }}>−{money(q.savings)}</Txt>
            </View>
          )}
          <View style={styles.total}>
            <Txt style={styles.totalText}>Итого</Txt>
            <Txt style={styles.totalText}>{money(q?.total)}</Txt>
          </View>
          <TengeNote total={q?.total} />
        </Card>

        <View onLayout={(e) => place("consent", e)} style={{ gap: 6 }}>
          <Consent offer checked={consent} onChange={setConsent} />
          {tried && !consent && (
            <Txt style={{ fontSize: 12, color: colors.danger }}>
              Отметьте согласие, чтобы продолжить
            </Txt>
          )}
        </View>
        {quoteFailed && (
          <Notice tone="error">Не удалось посчитать сумму заказа: {errorText(quote.error)}</Notice>
        )}
        {quoteFailed && (
          <Button
            kind="outline"
            small
            title="Попробовать ещё раз"
            testID="quote-retry"
            loading={quote.isFetching}
            onPress={() => void quote.refetch()}
            style={{ alignSelf: "center" }}
          />
        )}
        {q && !q.can_checkout && (
          <Notice tone="error">В корзине есть недоступные позиции — исправьте корзину.</Notice>
        )}
      </ScrollView>

      {/* Pinned under the form, so the order can be confirmed without scrolling to the end. */}
      <View style={styles.bar}>
        {error && <Notice tone="error">{error}</Notice>}
        <Button
          testID="place-order"
          title={submitting ? "Оформляем…" : `Подтвердить заказ${q ? ` на ${money(q.total)}` : ""}`}
          loading={submitting}
          disabled={quote.isFetching || !q?.can_checkout}
          onPress={confirmOrder}
        />
        {(quoteFailed || (tried && (missing || badEmail || !consent))) && (
          <Muted style={{ textAlign: "center", fontSize: 13 }}>
            {quoteFailed
              ? "Сумма не посчиталась: нажмите «Попробовать ещё раз» выше"
              : missing
                ? "Заполните имя, телефон полностью (+7 и 10 цифр), город и адрес"
                : badEmail
                  ? "Проверьте email или оставьте его пустым"
                  : "Отметьте согласие выше"}
          </Muted>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  h2: { fontSize: 24 },
  total: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingTop: 10,
  },
  totalText: { fontFamily: fonts.sansBold, fontSize: 18 },
  bar: {
    padding: 16,
    paddingTop: 10,
    gap: 8,
    backgroundColor: colors.cream,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
});
