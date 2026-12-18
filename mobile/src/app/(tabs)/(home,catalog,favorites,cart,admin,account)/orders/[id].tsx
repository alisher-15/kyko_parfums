import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import {
  Alert,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { StatusBadge } from "@/components/shop";
import {
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loader,
  Muted,
  Notice,
  PressScale,
  Title,
  Txt,
} from "@/components/ui";
import { ApiError, api, errorText } from "@/lib/api";
import { CONTACTS, whatsappAbout } from "@/lib/contacts";
import { dateTime, percentOff, tenge, volumeLabel } from "@/lib/format";
import { usePushStatus } from "@/lib/notifications";
import { promotionLabel } from "@/lib/promotion-title";
import { useApi } from "@/lib/queries";
import type { Order } from "@/lib/types";
import { colors, fonts } from "@/theme";

/** Orders always show tenge: that is what is charged (as on the website's account pages). */
export default function OrderScreen() {
  const { id, created, key } = useLocalSearchParams<{
    id: string;
    created?: string;
    key?: string;
  }>();
  const orderId = Number(id);
  const queryClient = useQueryClient();
  const valid = Number.isInteger(orderId) && orderId > 0;
  // A guest's order: opened by its secret key, kept on this phone (lib/guest-orders.ts).
  const guest = typeof key === "string" && key.length > 0;
  const guestHeaders = guest ? { "X-Order-Key": key } : undefined;
  const mine = useApi<Order>(valid && !guest ? `/orders/${orderId}` : null);
  const theirs = useQuery<Order>({
    queryKey: [`/orders/guest/${orderId}`, key ?? null],
    queryFn: () => api<Order>(`/orders/guest/${orderId}`, { headers: guestHeaders }),
    enabled: valid && guest,
  });
  const order = guest ? theirs : mine;
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (order.error instanceof ApiError && order.error.status === 404) {
    return <EmptyState icon="receipt-outline" title="Заказ не найден" />;
  }
  if (order.error && !order.data) {
    return <ErrorState message={order.error.message} onRetry={() => void order.refetch()} />;
  }
  if (!order.data) return <Loader />;
  const o = order.data;

  const cancel = async () => {
    setCancelling(true);
    setError(null);
    try {
      const updated = guest
        ? await api<Order>(`/orders/guest/${o.id}/cancel`, {
            method: "POST",
            headers: guestHeaders,
          })
        : await api<Order>(`/orders/${o.id}/cancel`, { method: "POST" });
      queryClient.setQueryData(
        guest ? [`/orders/guest/${o.id}`, key] : [`/orders/${o.id}`, null],
        updated,
      );
      void queryClient.invalidateQueries({ queryKey: ["/orders"] });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setCancelling(false);
    }
  };
  const confirmCancel = () => {
    if (Platform.OS === "web") {
      // The web build (tests in a browser) asks too: a slip must not cancel an order.
      if (
        globalThis.confirm?.("Отменить заказ?\n\nЗаказ будет отменён, восстановить его нельзя.") ??
        true
      ) {
        void cancel();
      }
      return;
    }
    Alert.alert("Отменить заказ?", "Заказ будет отменён, восстановить его нельзя.", [
      { text: "Нет", style: "cancel" },
      { text: "Отменить заказ", style: "destructive", onPress: () => void cancel() },
    ]);
  };

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 14 }}
      refreshControl={
        <RefreshControl
          refreshing={order.isRefetching}
          onRefresh={() => void order.refetch()}
          tintColor={colors.gold}
        />
      }
    >
      <Stack.Screen options={{ title: `Заказ № ${o.id}` }} />
      {created === "1" && <Notice tone="success">Спасибо! Заказ оформлен.</Notice>}
      {o.channel === "online" && o.status === "new" && <NextSteps />}
      {/* Notifications go to a signed-in customer's phone: a guest's order has no account. */}
      {created === "1" && !guest && <PushOffer />}
      {created === "1" && guest && (
        <Notice>
          Заказ сохранён на этом телефоне: он есть в «Профиль» → «Мои заказы». Зарегистрируйтесь,
          чтобы получать уведомления о статусе.
        </Notice>
      )}

      <Card style={{ gap: 6 }}>
        <View style={styles.headRow}>
          <StatusBadge status={o.status} />
          <Muted style={{ fontSize: 13 }}>{dateTime(o.created_at)}</Muted>
        </View>
        <Txt
          style={{ fontFamily: fonts.sansBold, fontSize: 28, lineHeight: 34 }}
          testID="order-total"
        >
          {tenge(o.net_total)}
        </Txt>
        {o.discount_total > 0 && (
          <Txt style={{ color: colors.ok, fontSize: 14 }}>Скидка {tenge(o.discount_total)}</Txt>
        )}
        {o.returned_amount > 0 && (
          <Muted style={{ fontSize: 13 }}>
            Сумма заказа {tenge(o.total_amount)}, возвращено {tenge(o.returned_amount)}
          </Muted>
        )}
      </Card>

      <Card style={{ gap: 10 }}>
        <Title style={{ fontSize: 20, lineHeight: 25 }}>Состав</Title>
        {o.items.map((item, i) => (
          <View key={item.id} style={{ gap: 2 }}>
            {i > 0 && <Divider style={{ marginBottom: 10 }} />}
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
              {item.brand_name} {item.product_name}
            </Txt>
            <View style={styles.headRow}>
              <Muted style={{ fontSize: 13, flex: 1 }}>
                {volumeLabel(item.volume_ml, item.is_tester, item.option, item.is_decant)} ·{" "}
                {tenge(item.price_applied)} × {item.quantity}
                {item.quantity !== item.original_quantity
                  ? ` (было ${item.original_quantity})`
                  : ""}
              </Muted>
              <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
                {tenge(item.line_total)}
              </Txt>
            </View>
            {(item.promotion_title || item.discount_percent > 0) && (
              <Txt style={{ fontSize: 12, color: colors.gold }}>
                {item.promotion_title
                  ? promotionLabel(item.promotion_title)
                  : `Скидка ${percentOff(item.discount_percent)}`}
              </Txt>
            )}
            {item.returned_quantity > 0 && (
              <Muted style={{ fontSize: 12 }}>Возвращено: {item.returned_quantity} шт.</Muted>
            )}
          </View>
        ))}
      </Card>

      {o.channel === "online" && (
        <Card style={{ gap: 4 }}>
          <Title style={{ fontSize: 20, lineHeight: 25 }}>Доставка</Title>
          <Txt style={{ fontSize: 14 }}>
            {[o.delivery_city, o.delivery_address].filter(Boolean).join(", ")}
          </Txt>
          <Muted style={{ fontSize: 13 }}>
            {[o.contact_name, o.contact_phone, o.contact_email].filter(Boolean).join(" · ")}
          </Muted>
          {o.comment && <Muted style={{ fontSize: 13 }}>Комментарий: {o.comment}</Muted>}
        </Card>
      )}

      {o.events.length > 0 && (
        <Card style={{ gap: 10 }}>
          <Title style={{ fontSize: 20, lineHeight: 25 }}>История</Title>
          {[...o.events].reverse().map((e, i) => (
            <View key={i} style={styles.event}>
              <View style={[styles.dot, i === 0 && { backgroundColor: colors.gold }]} />
              <View style={{ flex: 1 }}>
                <Txt style={{ fontSize: 14 }}>{e.message}</Txt>
                <Muted style={{ fontSize: 12 }}>{dateTime(e.created_at)}</Muted>
              </View>
            </View>
          ))}
        </Card>
      )}

      {error && <Notice tone="error">{error}</Notice>}
      <Button
        kind="outline"
        icon="logo-whatsapp"
        title="Вопрос по заказу"
        onPress={() => Linking.openURL(whatsappAbout(orderQuestion(o.id)))}
      />
      {o.status === "new" && (
        // Secondary on purpose: a text link under the question, not a red button above it.
        <PressScale
          testID="cancel-order"
          accessibilityRole="button"
          accessibilityState={{ disabled: cancelling, busy: cancelling }}
          disabled={cancelling}
          onPress={confirmCancel}
          style={styles.cancel}
        >
          <Txt style={styles.cancelText}>{cancelling ? "Отменяем…" : "Отменить заказ"}</Txt>
        </PressScale>
      )}
      {created === "1" && (
        <Button kind="ghost" title="Продолжить покупки" onPress={() => router.navigate("/")} />
      )}
      <Muted style={{ textAlign: "center", fontSize: 12 }}>{CONTACTS[0].label}</Muted>
    </ScrollView>
  );
}

/** The WhatsApp message about an order (the website's order page sends the same). */
const orderQuestion = (id: number) => `Здравствуйте! Вопрос по заказу № ${id}`;

/**
 * «Что дальше» on a new online order: orders, payment and delivery are agreed in WhatsApp. The
 * hours are the ones on the contacts page; the website's order page says the same.
 */
function NextSteps() {
  return (
    <Card style={{ gap: 8 }}>
      <Title style={{ fontSize: 20, lineHeight: 25 }}>Что дальше</Title>
      {[
        `Менеджер напишет вам в WhatsApp с номера ${CONTACTS[0].label}. Отвечаем ежедневно с 10:00 до 22:00.`,
        "Подтвердит наличие, доставку и оплату (при получении или переводом).",
        "Статус заказа будет меняться на этой странице.",
      ].map((step, i) => (
        <View key={i} style={styles.step}>
          <Txt style={styles.stepNumber}>{i + 1}</Txt>
          <Txt style={{ flex: 1, fontSize: 14 }}>{step}</Txt>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  stepNumber: { fontFamily: fonts.sansBold, fontSize: 14, color: colors.gold, width: 16 },
  cancel: { alignSelf: "center", paddingVertical: 10, paddingHorizontal: 16 },
  cancelText: { fontSize: 14, color: colors.danger, textDecorationLine: "underline" },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  event: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.line, marginTop: 6 },
});

/** Right after an order: the moment to ask about notifications (iOS asks only once). */
function PushOffer() {
  const { status, enable } = usePushStatus();
  if (status !== "undetermined") return null;
  return (
    <Card style={{ gap: 10 }}>
      <Txt style={{ fontFamily: fonts.sansSemi }}>Сообщать о статусе заказа?</Txt>
      <Muted style={{ fontSize: 13 }}>
        Пришлём уведомление, когда заказ примут в работу, отправят и доставят.
      </Muted>
      <Button
        testID="enable-push"
        small
        icon="notifications-outline"
        title="Включить уведомления"
        onPress={() => void enable()}
        style={{ alignSelf: "flex-start" }}
      />
    </Card>
  );
}
