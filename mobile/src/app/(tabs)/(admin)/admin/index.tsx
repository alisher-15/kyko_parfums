import Ionicons from "@expo/vector-icons/Ionicons";
import { router, type Href } from "expo-router";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useTabBarInset } from "@/components/tab-stack";
import { Button, EmptyState, Eyebrow, Muted, Title, Txt } from "@/components/ui";
import type { AdminOrderBrief, CountBrief, ReceiptBrief, Stats } from "@/lib/admin-types";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS, tenge } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { groupedSections, isStaff, may, type AdminSection } from "@/lib/staff";
import type { Page } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

/**
 * The shop's admin for staff: the sections their role opens, in the website menu's groups, as
 * compact rows; the two everyday jobs (a sale, a receipt) as buttons on top, and for the owner a
 * strip of today's numbers from the overview (GET /admin/stats). Rows carry what waits: new
 * orders, wholesale requests, receipts and counts still in draft.
 */
/** Drafts only (the server filters), so an old one isn't lost behind the newest hundred. */
const DRAFTS = { status: "draft", limit: 500 };

export default function AdminHome() {
  const tabInset = useTabBarInset();
  const { user } = useAuth();
  const role = user?.role;
  const owner = role === "admin";
  // The count of new orders on the orders row (only the total is read).
  const fresh = useApi<Page<AdminOrderBrief>>(may(role, "orders") ? "/admin/orders" : null, {
    status: "new",
    page_size: 1,
  });
  const stats = useApi<Stats>(owner ? "/admin/stats" : null);
  const receipts = useApi<ReceiptBrief[]>(may(role, "stock") ? "/admin/receipts" : null, DRAFTS);
  const counts = useApi<CountBrief[]>(may(role, "stock") ? "/admin/counts" : null, DRAFTS);
  if (!user || !isStaff(user.role)) {
    return <EmptyState icon="lock-closed-outline" title="Только для сотрудников магазина" />;
  }
  const canSell = may(role, "till");
  const canReceive = may(role, "stock");
  const drafts = (list: { status: string }[] | undefined) =>
    list?.filter((d) => d.status === "draft").length ?? 0;
  const badges: Partial<Record<AdminSection["href"], { count: number; label: string }>> = {
    "/admin/orders": { count: fresh.data?.total ?? 0, label: "нов." },
    "/admin/users": { count: stats.data?.wholesale_requests ?? 0, label: "заявк." },
    "/admin/receipts": { count: drafts(receipts.data), label: "черн." },
    "/admin/counts": { count: drafts(counts.data), label: "черн." },
  };
  const refreshing =
    fresh.isRefetching || stats.isRefetching || receipts.isRefetching || counts.isRefetching;
  const refresh = () => {
    if (may(role, "orders")) void fresh.refetch();
    if (owner) void stats.refetch();
    if (canReceive) {
      void receipts.refetch();
      void counts.refetch();
    }
  };
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: 16 + tabInset, gap: 16 }}
      scrollIndicatorInsets={{ bottom: tabInset }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.gold} />
      }
    >
      <View style={{ gap: 2 }}>
        <Eyebrow>{ROLE_LABELS[user.role]}</Eyebrow>
        <Title>Управление магазином</Title>
        <Muted style={{ fontSize: 13 }}>{user.email}</Muted>
      </View>
      {owner && stats.data && <Today stats={stats.data} newOrders={fresh.data?.total} />}
      {(canSell || canReceive) && (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {canSell && (
            <Button
              title="Касса"
              icon="cart-outline"
              testID="admin-quick-pos"
              style={{ flex: 1 }}
              onPress={() => router.push("/admin/pos")}
            />
          )}
          {canReceive && (
            <Button
              kind={canSell ? "outline" : "primary"}
              title="Приёмка"
              icon="download-outline"
              testID="admin-quick-receipts"
              style={{ flex: 1 }}
              onPress={() => router.push("/admin/receipts")}
            />
          )}
        </View>
      )}
      {groupedSections(role).map((g) => (
        <View key={g.key} style={{ gap: 6 }}>
          {/* A group of one with the section's own name needs no heading («Настройки»). */}
          {!(g.sections.length === 1 && g.sections[0].title === g.title) && (
            <Txt style={styles.group}>{g.title}</Txt>
          )}
          <View style={styles.list}>
            {g.sections.map((s, i) => (
              <Row key={s.href} section={s} badge={badges[s.href]} first={i === 0} />
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

/** Today at a glance, for the owner: each number opens the list it counts. */
function Today({ stats, newOrders }: { stats: Stats; newOrders: number | undefined }) {
  const fresh = newOrders ?? stats.orders_by_status.new ?? 0;
  const cells: { label: string; value: string; href: Href; accent: boolean }[] = [
    {
      label: "Новые заказы",
      value: String(fresh),
      href: { pathname: "/admin/orders", params: { status: "new" } },
      accent: fresh > 0,
    },
    {
      label: `Касса сегодня · ${stats.store_sales_today}`,
      // The same figure and list as «Магазин сегодня» on the overview.
      value: tenge(stats.store_sales_net_today ?? stats.store_revenue_today),
      href: { pathname: "/admin/orders", params: { channel: "store", period: "today" } },
      accent: false,
    },
    {
      label: "Заявки на опт",
      value: String(stats.wholesale_requests),
      href: { pathname: "/admin/users", params: { requests: "true" } },
      accent: stats.wholesale_requests > 0,
    },
    {
      label: "Нужно заказать",
      value: String(stats.variants_backordered),
      href: { pathname: "/admin/products", params: { stock_state: "minus" } },
      accent: stats.variants_backordered > 0,
    },
  ];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 8 }}
      accessibilityLabel="Сегодня"
    >
      {cells.map((c) => (
        <Pressable
          key={c.label}
          accessibilityRole="link"
          accessibilityLabel={`${c.label}: ${c.value}`}
          onPress={() => router.push(c.href)}
          style={({ pressed }) => [
            styles.cell,
            c.accent && styles.cellAccent,
            pressed && { opacity: 0.7 },
          ]}
        >
          <Muted style={{ fontSize: 12 }} numberOfLines={1}>
            {c.label}
          </Muted>
          <Txt style={styles.cellValue} numberOfLines={1}>
            {c.value}
          </Txt>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** A section's row: icon, title, hint, and what waits there («3 нов.»). */
function Row({
  section: s,
  badge,
  first,
}: {
  section: AdminSection;
  badge?: { count: number; label: string };
  first: boolean;
}) {
  const count = badge?.count ?? 0;
  return (
    <Pressable
      testID={`admin-${s.href.split("/").pop()}`}
      accessibilityRole="button"
      accessibilityLabel={count > 0 ? `${s.title}, ${count} ${badge?.label}` : s.title}
      onPress={() => router.push(s.href)}
      style={({ pressed }) => [
        styles.row,
        !first && styles.rowLine,
        pressed && { backgroundColor: colors.goldSoft },
      ]}
    >
      <Ionicons name={s.icon} size={20} color={colors.gold} />
      <View style={{ flex: 1 }}>
        <Txt style={styles.title}>{s.title}</Txt>
        <Muted style={{ fontSize: 12 }} numberOfLines={1}>
          {s.hint}
        </Muted>
      </View>
      {count > 0 && (
        <View style={styles.badge}>
          <Txt style={styles.badgeText}>
            {count > 99 ? "99+" : count} {badge?.label}
          </Txt>
        </View>
      )}
      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  group: {
    fontFamily: fonts.sansSemi,
    fontSize: 12,
    color: colors.muted,
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  list: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 52,
  },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  badge: {
    backgroundColor: colors.velvet,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: { color: colors.white, fontFamily: fonts.sansSemi, fontSize: 12 },
  title: { fontFamily: fonts.sansSemi, fontSize: 15 },
  cell: {
    minWidth: 130,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 2,
  },
  cellAccent: { borderColor: colors.gold, backgroundColor: colors.goldSoft },
  cellValue: { fontFamily: fonts.sansBold, fontSize: 18 },
});
