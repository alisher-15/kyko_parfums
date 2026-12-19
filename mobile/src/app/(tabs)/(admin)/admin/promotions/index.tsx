import { useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Switch, View } from "react-native";
import { AdminScreen, Pill, confirm } from "@/components/admin/kit";
import { Button, EmptyState, ErrorState, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { Promotion, PromotionBrief, PromotionStatus } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { assetUrl } from "@/lib/config";
import { PROMOTION_STATUS_LABELS, percentOff, plural, shortDate } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

const STATUS_TONES: Record<PromotionStatus, "ok" | "gold" | "muted" | "warn"> = {
  running: "ok",
  scheduled: "gold",
  ended: "muted",
  off: "warn",
};

/** «1 ноя — 30 ноя», «до 30 ноя», «без срока». */
function promotionDates(p: Pick<PromotionBrief, "starts_on" | "ends_on">): string {
  if (p.starts_on && p.ends_on) return `${shortDate(p.starts_on)} — ${shortDate(p.ends_on)}`;
  if (p.starts_on) return `с ${shortDate(p.starts_on)}`;
  if (p.ends_on) return `до ${shortDate(p.ends_on)}`;
  return "без срока";
}

/** Every part of what it covers, as the site's list says it («2 бренда, 1 раздел»). */
function scopeText(p: PromotionBrief): string {
  if (p.all_products) return "весь каталог";
  const parts = [];
  if (p.brands_count) {
    parts.push(`${p.brands_count} ${plural(p.brands_count, "бренд", "бренда", "брендов")}`);
  }
  if (p.categories_count) {
    parts.push(
      `${p.categories_count} ${plural(p.categories_count, "раздел", "раздела", "разделов")}`,
    );
  }
  if (p.products_count) {
    parts.push(`${p.products_count} ${plural(p.products_count, "товар", "товара", "товаров")}`);
  }
  return parts.join(", ") || "0 товаров";
}

export default function PromotionsScreen() {
  return (
    <AdminScreen title="Акции" area={null}>
      <Promotions />
    </AdminScreen>
  );
}

function Promotions() {
  const list = useApi<PromotionBrief[]>("/admin/promotions");
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // A switch moved and not answered yet stays where the finger put it (no flicker back).
  const [moving, setMoving] = useState<Record<number, boolean>>({});

  // The home page's banners and every price a promotion touches change with it.
  const refresh = () =>
    queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && !q.queryKey[0].startsWith("/admin/orders"),
    });
  const run = async (id: number, action: () => Promise<void>) => {
    setBusy(id);
    setMsg(null);
    try {
      await action();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const toggle = async (p: PromotionBrief, on: boolean) => {
    // A discount switched on changes prices for buyers at once: ask first. Off is one tap.
    if (
      on &&
      p.discount_percent !== null &&
      !(await confirm(
        `Включить акцию ${percentOff(p.discount_percent)}?`,
        `«${p.title}»: ${percentOff(p.discount_percent)} — ${scopeText(p)}. Цены на сайте, в приложении и на кассе изменятся сразу (в дни акции).`,
        "Включить",
      ))
    ) {
      return;
    }
    setMoving((m) => ({ ...m, [p.id]: on }));
    await run(p.id, async () => {
      await api(`/admin/promotions/${p.id}`, { method: "PATCH", body: { is_active: on } });
      await refresh();
    });
    setMoving(({ [p.id]: _, ...rest }) => rest);
  };
  const duplicate = (p: PromotionBrief) =>
    run(p.id, async () => {
      const copy = await api<Promotion>(`/admin/promotions/${p.id}/duplicate`, { method: "POST" });
      await refresh();
      router.push({ pathname: "/admin/promotions/[id]", params: { id: copy.id } });
    });

  if (list.error && !list.data)
    return <ErrorState message={list.error.message} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Loader />;
  return (
    <FlatList
      data={list.data}
      keyExtractor={(p) => String(p.id)}
      contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
      refreshControl={
        <RefreshControl
          refreshing={list.isRefetching}
          onRefresh={() => void list.refetch()}
          tintColor={colors.gold}
        />
      }
      ListHeaderComponent={
        <View style={{ gap: 10, marginBottom: 4 }}>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Button
              title="Новая акция"
              icon="add"
              testID="promotion-new"
              style={{ flex: 1 }}
              onPress={() =>
                router.push({ pathname: "/admin/promotions/[id]", params: { id: "new" } })
              }
            />
            {/* «Баннеры и сторис» is not a section of the admin home: it is made for promotions. */}
            <Button
              kind="outline"
              title="Баннеры и сторис"
              icon="image-outline"
              testID="promotion-creatives"
              style={{ flex: 1 }}
              onPress={() => router.push("/admin/creatives")}
            />
          </View>
          <Muted style={{ fontSize: 13 }}>
            Баннер на главной и, если указан процент, скидка от розничной цены на весь каталог,
            бренды, разделы или отдельные товары. «Дублировать» создаёт выключенную акцию с теми же
            условиями — поправьте даты и включите.
          </Muted>
          {msg && <Notice tone="error">{msg}</Notice>}
        </View>
      }
      ListEmptyComponent={
        <EmptyState
          icon="pricetags-outline"
          title="Акций пока нет"
          text="Создайте баннер для главной страницы."
        />
      }
      renderItem={({ item: p }) => (
        <Pressable
          accessibilityRole="button"
          testID={`promotion-${p.id}`}
          onPress={() => router.push({ pathname: "/admin/promotions/[id]", params: { id: p.id } })}
          style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
        >
          {/* 3:2 like the home page's card, the picture whole: a finished banner's text is on it. */}
          <View style={styles.banner}>
            {!!p.image_url && (
              <Image
                source={{ uri: assetUrl(p.image_url) ?? undefined }}
                style={StyleSheet.absoluteFill}
                contentFit="contain"
              />
            )}
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 15 }} numberOfLines={2}>
              {p.title}
            </Txt>
            <Muted style={{ fontSize: 12 }}>
              {p.discount_percent !== null
                ? `${percentOff(p.discount_percent)} · `
                : "только баннер · "}
              {scopeText(p)} · {promotionDates(p)}
            </Muted>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pill label={PROMOTION_STATUS_LABELS[p.status]} tone={STATUS_TONES[p.status]} />
              <Button
                small
                kind="outline"
                title="Дублировать"
                accessibilityLabel={`Дублировать акцию ${p.title}`}
                disabled={busy === p.id}
                onPress={() => void duplicate(p)}
              />
            </View>
          </View>
          <Switch
            testID={`promotion-switch-${p.id}`}
            value={moving[p.id] ?? p.is_active}
            disabled={busy === p.id}
            onValueChange={(on) => void toggle(p, on)}
            trackColor={{ true: colors.gold, false: colors.line }}
            thumbColor={colors.white}
            accessibilityLabel={`Включена: ${p.title}`}
          />
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
  banner: {
    width: 96,
    aspectRatio: 3 / 2,
    borderRadius: radius.sm,
    overflow: "hidden",
    backgroundColor: colors.ink,
  },
});
