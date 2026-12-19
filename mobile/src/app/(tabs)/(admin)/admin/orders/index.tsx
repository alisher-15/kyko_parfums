import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { DateRangePicker } from "@/components/admin/date-picker";
import { AdminScreen, Pill, SearchBox, Segmented } from "@/components/admin/kit";
import { StatusBadge } from "@/components/shop";
import { Button, Chip, EmptyState, ErrorState, Loader, Muted, Txt } from "@/components/ui";
import type { AdminOrderBrief, OrderCounts } from "@/lib/admin-types";
import { PERIODS, isPeriod, periodDates, shopDate, type Period } from "@/lib/admin-periods";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS, STATUS_LABELS, dateTime, orderSourceLabel, tenge } from "@/lib/format";
import { useApi, usePages } from "@/lib/queries";
import { may } from "@/lib/staff";
import type { OrderChannel, OrderStatus } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

export default function AdminOrdersScreen() {
  return (
    <AdminScreen title="Заказы" area="orders">
      <Orders />
    </AdminScreen>
  );
}

type PeriodChoice = Period | "" | "custom";

/**
 * The orders list, as on the website: channel, status (with counts), a period in the shop's days,
 * «С возвратами», and one buyer's orders (`user_id`, from «Пользователи»). The screen stays in
 * the stack under an opened order, so Back returns to the same filters.
 */
function Orders() {
  const params = useLocalSearchParams<{
    status?: string;
    channel?: string;
    period?: string;
    has_returns?: string;
    user_id?: string;
    user?: string;
  }>();
  const [status, setStatus] = useState<OrderStatus | "">((params.status as OrderStatus) ?? "");
  const [channel, setChannel] = useState<OrderChannel | "">((params.channel as OrderChannel) ?? "");
  const [period, setPeriod] = useState<PeriodChoice>(isPeriod(params.period) ? params.period : "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [returns, setReturns] = useState(params.has_returns === "true");
  const [buyer, setBuyer] = useState<{ id: string; name: string } | null>(
    params.user_id && /^\d+$/.test(params.user_id)
      ? { id: params.user_id, name: params.user ?? `№ ${params.user_id}` }
      : null,
  );
  const [q, setQ] = useState("");
  const dates =
    period === "custom"
      ? { date_from: from || undefined, date_to: to || undefined }
      : period
        ? periodDates(period, shopDate())
        : {};
  const filters = {
    channel,
    q,
    ...dates,
    has_returns: returns || undefined,
    user_id: buyer?.id,
  };
  const orders = usePages<AdminOrderBrief>("/admin/orders", { ...filters, status });
  // The status buttons keep their numbers while a new filter's arrive.
  const counts = useApi<OrderCounts>("/admin/orders/counts", filters, { keepPrevious: true });
  const items = useMemo(() => orders.data?.pages.flatMap((p) => p.items) ?? [], [orders.data]);
  const byStatus = counts.data?.by_status;
  const till = may(useAuth().user?.role, "till");

  return (
    <View style={{ flex: 1 }}>
      <View style={{ gap: 8, paddingTop: 12, paddingBottom: 8 }}>
        <View style={{ paddingHorizontal: 16 }}>
          <SearchBox value={q} onChange={setQ} placeholder="№, email, имя, телефон" />
        </View>
        {/* «Новый заказ» and «Касса» take money: the owner's and the cashiers' (as on the site). */}
        {till && (
          <View style={{ paddingHorizontal: 16, flexDirection: "row", gap: 8 }}>
            <Button
              small
              kind="outline"
              icon="create-outline"
              title="Новый заказ"
              testID="orders-new"
              onPress={() => router.push("/admin/orders/new")}
              style={{ flex: 1, minHeight: 44 }}
            />
            <Button
              small
              icon="add"
              title="Касса"
              onPress={() => router.push("/admin/pos")}
              style={{ flex: 1, minHeight: 44 }}
            />
          </View>
        )}
        <Segmented
          value={channel}
          onChange={setChannel}
          options={[
            { value: "", label: "Все каналы" },
            { value: "online", label: "Сайт" },
            { value: "store", label: "Магазин" },
          ]}
        />
        <Segmented<PeriodChoice>
          value={period}
          onChange={setPeriod}
          options={[
            { value: "", label: "За всё время" },
            ...PERIODS.map((p) => ({ value: p.key as PeriodChoice, label: p.label })),
            { value: "custom", label: "Период" },
          ]}
        />
        {period === "custom" && (
          // One compact field; the days are picked in a sheet, one full-width month at a time.
          <View style={{ paddingHorizontal: 16 }}>
            <DateRangePicker
              from={from}
              to={to}
              onChange={(f, t) => {
                setFrom(f);
                setTo(t);
              }}
            />
          </View>
        )}
        <View style={{ paddingHorizontal: 16, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <Chip label="С возвратами" active={returns} onPress={() => setReturns(!returns)} />
          {buyer && (
            <Chip label={`Покупатель: ${buyer.name} ✕`} active onPress={() => setBuyer(null)} />
          )}
        </View>
        <Segmented
          value={status}
          onChange={setStatus}
          options={[
            { value: "" as OrderStatus | "", label: "Все", count: counts.data?.total },
            ...(Object.keys(STATUS_LABELS) as OrderStatus[]).map((s) => ({
              value: s,
              label: STATUS_LABELS[s],
              count: byStatus?.[s],
            })),
          ]}
        />
      </View>
      {orders.error && !orders.data ? (
        <ErrorState message={orders.error.message} onRetry={() => void orders.refetch()} />
      ) : !orders.data ? (
        <Loader />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(o) => String(o.id)}
          contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 10, flexGrow: 1 }}
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (orders.hasNextPage && !orders.isFetchingNextPage) void orders.fetchNextPage();
          }}
          refreshControl={
            <RefreshControl
              refreshing={orders.isRefetching && !orders.isFetchingNextPage}
              onRefresh={() => void orders.refetch()}
              tintColor={colors.gold}
            />
          }
          ListFooterComponent={orders.isFetchingNextPage ? <Loader /> : undefined}
          ListEmptyComponent={<EmptyState icon="receipt-outline" title="Заказов нет" />}
          renderItem={({ item: o }) => <OrderCard order={o} />}
        />
      )}
    </View>
  );
}

function OrderCard({ order: o }: { order: AdminOrderBrief }) {
  const guest = o.channel === "online" && !o.user_email;
  const backorder = o.has_backorder && (o.status === "new" || o.status === "processing");
  return (
    <Pressable
      testID={`admin-order-${o.id}`}
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/admin/orders/[id]", params: { id: o.id } })}
      style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.cream }]}
    >
      <View style={styles.row}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
          <Txt style={{ fontFamily: fonts.sansBold }}>№ {o.id}</Txt>
          <Pill tone={o.channel === "store" ? "gold" : "muted"} label={orderSourceLabel(o)} />
          {backorder && <Pill tone="warn" label="под заказ" />}
        </View>
        <StatusBadge status={o.status} />
      </View>
      <Txt style={{ fontSize: 14 }}>{o.contact_name ?? "Покупатель без имени"}</Txt>
      <Muted style={{ fontSize: 12 }}>
        {[o.contact_phone, ROLE_LABELS[o.customer_role], guest ? "без регистрации" : o.user_email]
          .filter(Boolean)
          .join(" · ")}
      </Muted>
      <View style={styles.row}>
        <Muted style={{ fontSize: 12 }}>
          {dateTime(o.created_at)} · {o.items_count} шт.
        </Muted>
        <View style={{ alignItems: "flex-end" }}>
          <Txt style={{ fontFamily: fonts.sansBold }}>{tenge(o.total_amount)}</Txt>
          {o.returned_amount > 0 && (
            <Txt style={{ fontSize: 12, color: colors.danger }}>
              возврат −{tenge(o.returned_amount)}
            </Txt>
          )}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.faint} style={styles.chevron} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 12,
    paddingRight: 28,
    gap: 4,
  },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  chevron: { position: "absolute", right: 8, top: "50%" },
});
