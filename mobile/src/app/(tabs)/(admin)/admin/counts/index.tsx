import { router } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { AdminScreen, Pill } from "@/components/admin/kit";
import { Button, EmptyState, ErrorState, Loader, Muted, Notice, Txt } from "@/components/ui";
import { DocListBar, useDocList, type DocFilter } from "@/components/admin/doc-list";
import type { CountBrief, StockCount } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { colors, fonts, radius } from "@/theme";

export default function CountsScreen() {
  return (
    <AdminScreen title="Пересчёт" area="stock">
      <Counts />
    </AdminScreen>
  );
}

function Counts() {
  const [status, setStatus] = useState<DocFilter>("all");
  const [q, setQ] = useState("");
  const list = useDocList<CountBrief>("/admin/counts", status, q);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api<StockCount>("/admin/counts", { body: {} });
      list.refetch();
      router.push({ pathname: "/admin/counts/[id]", params: { id: c.id } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (list.error && !list.items)
    return <ErrorState message={list.error.message} onRetry={list.refetch} />;
  if (!list.items) return <Loader />;
  return (
    <FlatList
      data={list.items}
      keyboardShouldPersistTaps="handled"
      keyExtractor={(c) => String(c.id)}
      contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
      refreshControl={
        <RefreshControl
          refreshing={list.refreshing}
          onRefresh={list.refetch}
          tintColor={colors.gold}
        />
      }
      ListHeaderComponent={
        <View style={{ gap: 10, marginBottom: 4 }}>
          <Button
            title="Новый пересчёт"
            icon="add"
            loading={busy}
            onPress={() => void create()}
            testID="count-new"
          />
          <Muted style={{ fontSize: 13 }}>
            Пересчёт товара на полке: отсканируйте всё, что лежит, и проведите документ. Остатки
            станут равны посчитанному, расхождения запишутся в журнал склада.
          </Muted>
          {error && <Notice tone="error">{error}</Notice>}
          <DocListBar
            status={status}
            onStatus={setStatus}
            q={q}
            onQ={setQ}
            draftLabel="Идёт пересчёт"
            placeholder="Комментарий или номер"
          />
        </View>
      }
      ListFooterComponent={
        list.more ? (
          <Button
            small
            kind="ghost"
            title="Показать ещё"
            loading={list.loadingMore}
            onPress={list.loadMore}
          />
        ) : undefined
      }
      ListEmptyComponent={
        list.filtered ? (
          <EmptyState icon="search-outline" title="Ничего не найдено" />
        ) : (
          <EmptyState icon="clipboard-outline" title="Пересчётов пока нет" />
        )
      }
      renderItem={({ item: c }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: "/admin/counts/[id]", params: { id: c.id } })}
          style={({ pressed }) => [styles.card, pressed && { backgroundColor: colors.cream }]}
        >
          <View style={styles.row}>
            <Txt style={{ fontFamily: fonts.sansBold }}>Пересчёт № {c.id}</Txt>
            <Pill
              tone={c.status === "draft" ? "gold" : "muted"}
              label={c.status === "draft" ? "Идёт пересчёт" : "Проведена"}
            />
          </View>
          {c.note && <Txt style={{ fontSize: 14 }}>{c.note}</Txt>}
          <Muted style={{ fontSize: 12 }}>
            {c.lines} поз. · расхождение {c.difference > 0 ? `+${c.difference}` : c.difference} шт.
            · {dateTime(c.posted_at ?? c.created_at)}
          </Muted>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 12,
    gap: 4,
  },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
});
