import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useTabBarInset } from "@/components/tab-stack";
import { Button, EmptyState, Eyebrow, Muted, Title, Txt } from "@/components/ui";
import type { AdminOrderBrief } from "@/lib/admin-types";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { groupedSections, isStaff, may, type AdminSection } from "@/lib/staff";
import type { Page } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

/**
 * The shop's admin for staff: the sections their role opens (as in the website's menu), in groups,
 * with the two everyday jobs (a sale, a receipt) as buttons on top.
 */
export default function AdminHome() {
  const tabInset = useTabBarInset();
  const { user } = useAuth();
  const role = user?.role;
  // The count of new orders on the orders tile (only the total is read).
  const fresh = useApi<Page<AdminOrderBrief>>(may(role, "orders") ? "/admin/orders" : null, {
    status: "new",
    page_size: 1,
  });
  if (!user || !isStaff(user.role)) {
    return <EmptyState icon="lock-closed-outline" title="Только для сотрудников магазина" />;
  }
  const canSell = may(role, "till");
  const canReceive = may(role, "stock");
  const newOrders = fresh.data?.total ?? 0;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: 16 + tabInset, gap: 16 }}
      scrollIndicatorInsets={{ bottom: tabInset }}
      refreshControl={
        <RefreshControl
          refreshing={fresh.isRefetching}
          onRefresh={() => void fresh.refetch()}
          tintColor={colors.gold}
        />
      }
    >
      <View style={{ gap: 2 }}>
        <Eyebrow>{ROLE_LABELS[user.role]}</Eyebrow>
        <Title>Управление магазином</Title>
        <Muted style={{ fontSize: 13 }}>{user.email}</Muted>
      </View>
      {(canSell || canReceive) && (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {canSell && (
            <Button
              title="Продажа"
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
        <View key={g.key} style={{ gap: 8 }}>
          <Txt style={styles.group}>{g.title}</Txt>
          <View style={styles.grid}>
            {g.sections.map((s) => (
              <Tile key={s.href} section={s} badge={s.href === "/admin/orders" ? newOrders : 0} />
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

/** A section's tile; `badge` is the number of new orders on «Заказы и продажи». */
function Tile({ section: s, badge }: { section: AdminSection; badge: number }) {
  return (
    <Pressable
      testID={`admin-${s.href.split("/").pop()}`}
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${s.title}, новых: ${badge}` : s.title}
      onPress={() => router.push(s.href)}
      style={({ pressed }) => [styles.tile, pressed && { backgroundColor: colors.goldSoft }]}
    >
      <View style={styles.tileTop}>
        <View style={styles.icon}>
          <Ionicons name={s.icon} size={22} color={colors.gold} />
        </View>
        {badge > 0 && (
          <View style={styles.badge}>
            <Txt style={styles.badgeText}>{badge > 99 ? "99+ нов." : `${badge} нов.`}</Txt>
          </View>
        )}
      </View>
      <Txt style={styles.title}>{s.title}</Txt>
      <Muted style={{ fontSize: 12, lineHeight: 16 }}>{s.hint}</Muted>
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
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: {
    flexBasis: "47%",
    flexGrow: 1,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 14,
    gap: 6,
  },
  tileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  icon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    backgroundColor: colors.velvet,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: { color: colors.white, fontFamily: fonts.sansSemi, fontSize: 12 },
  title: { fontFamily: fonts.sansSemi, fontSize: 15 },
});
