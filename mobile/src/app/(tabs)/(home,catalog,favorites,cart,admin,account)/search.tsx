import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { searchCatalog } from "@/components/jewel";
import { ProductImage } from "@/components/product";
import { Button, Chip, Loader, Muted, Txt } from "@/components/ui";
import { whatsappAbout } from "@/lib/contacts";
import { useCurrency } from "@/lib/currency";
import { plural } from "@/lib/format";
import { useApi } from "@/lib/queries";
import {
  clearSearchHistory,
  commitSearch,
  searchHistory,
  useCommitOnPause,
  useSuggestions,
  type Suggestions,
} from "@/lib/search";
import type { Brand } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

/**
 * The search screen, as in Kaspi (the website's /search and header dropdown are the same): the
 * home screen's field opens it with the keyboard up. Before typing: «Вы искали» and the top
 * brands; while typing: the brands and up to six products it finds, «Показать все» and, when
 * nothing is found, a question in WhatsApp. «Найти» opens the whole list in the catalog.
 */
export default function SearchScreen() {
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const suggestions = useSuggestions(text);
  useCommitOnPause(suggestions);

  const submit = () => {
    if (text.trim()) openResults(text, null);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.cream, paddingTop: insets.top }}>
      <View style={styles.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Назад"
          onPress={() => router.back()}
          hitSlop={10}
          style={styles.back}
        >
          <Ionicons name="chevron-back" size={24} color={colors.ink} />
        </Pressable>
        <View style={styles.field}>
          <Ionicons name="search-outline" size={18} color={colors.muted} />
          <TextInput
            testID="search-input"
            value={text}
            onChangeText={setText}
            onSubmitEditing={submit}
            placeholder="Аромат, бренд или нота"
            placeholderTextColor={colors.faint}
            accessibilityLabel="Поиск по аромату или бренду"
            returnKeyType="search"
            autoFocus
            autoCorrect={false}
            style={styles.input}
          />
          {!!text && (
            <Pressable accessibilityLabel="Очистить" onPress={() => setText("")} hitSlop={10}>
              <Ionicons name="close-circle" size={18} color={colors.faint} />
            </Pressable>
          )}
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: 24 }}
      >
        <Panel text={text} s={suggestions} onPickQuery={setText} />
      </ScrollView>
    </View>
  );
}

/** «Показать все 12 товаров», as on the website (SearchPanel.showAll). */
const showAll = (n: number) =>
  n === 1 ? "Открыть в каталоге" : `Показать все ${n} ${plural(n, "товар", "товара", "товаров")}`;

/** The whole list in the catalog («Найти», «Показать все»): the search screen closes first. */
function openResults(query: string, found: number | null) {
  void commitSearch(query, found);
  router.back();
  searchCatalog(query);
}

function Panel({
  text,
  s,
  onPickQuery,
}: {
  text: string;
  s: Suggestions;
  onPickQuery: (q: string) => void;
}) {
  const { money } = useCurrency();
  if (!s.query) return <BeforeTyping short={!!text.trim()} onPickQuery={onPickQuery} />;
  if (s.error && !s.products) {
    return (
      <View style={styles.block}>
        <Txt>{s.error}</Txt>
        <Button
          title="Повторить"
          icon="refresh"
          kind="outline"
          testID="search-retry"
          loading={s.loading}
          onPress={s.retry}
        />
      </View>
    );
  }
  if (!s.products) return <Loader />;

  const picked = () => void commitSearch(s.query ?? "", s.found);
  const items = s.products.items;

  if (!s.brands.length && !items.length) {
    return (
      <View style={styles.block}>
        <Txt>Ничего не нашли по «{s.query}».</Txt>
        <Button
          title="Спросить в WhatsApp"
          icon="logo-whatsapp"
          onPress={() => {
            picked();
            void Linking.openURL(whatsappAbout(`Здравствуйте! Есть ли у вас «${s.query}»?`));
          }}
        />
      </View>
    );
  }
  // Nothing matched word for word: the API sent the closest products instead (`similar`),
  // shown at once under a note, as on the website.
  const similar = s.products.similar && items.length > 0;

  return (
    <View style={{ paddingVertical: 8 }}>
      {s.brands.length > 0 && (
        <View style={styles.chips} accessibilityLabel="Бренды">
          {s.brands.map((b) => (
            <Chip
              key={b.id}
              label={`${b.name} · ${b.product_count}`}
              onPress={() => {
                picked();
                router.push({ pathname: "/collection", params: { brand_id: b.id, title: b.name } });
              }}
            />
          ))}
        </View>
      )}
      {similar && <Muted style={styles.note}>Точных совпадений нет. Возможно, вы искали:</Muted>}
      {items.map((p) => (
        <Pressable
          key={p.id}
          testID={`suggestion-${p.id}`}
          accessibilityRole="link"
          onPress={() => {
            picked();
            router.push({ pathname: "/product/[id]", params: { id: p.id } });
          }}
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.white }]}
        >
          <ProductImage uri={p.image_url} seed={p.id} style={styles.thumb} iconSize={18} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.brand} numberOfLines={1}>
              {p.brand.name}
            </Text>
            <Txt style={{ fontFamily: fonts.sansSemi }} numberOfLines={1}>
              {p.name}
            </Txt>
          </View>
          {p.min_price !== null && <Txt style={styles.price}>от {money(p.min_price)}</Txt>}
        </Pressable>
      ))}
      {items.length > 0 && (
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <Button
            kind="outline"
            title={showAll(s.products.total)}
            onPress={() => openResults(s.query ?? "", s.found)}
          />
        </View>
      )}
    </View>
  );
}

/** Before two letters: «Вы искали» (this phone's last searches) and the top brands. */
function BeforeTyping({
  short,
  onPickQuery,
}: {
  short: boolean;
  onPickQuery: (q: string) => void;
}) {
  const [history, setHistory] = useState<string[]>([]);
  useEffect(() => {
    void searchHistory().then(setHistory);
  }, []);
  const brands = useApi<Brand[]>("/brands");
  const top = (brands.data ?? []).filter((b) => b.is_top).slice(0, 12);
  return (
    <View style={styles.block}>
      {short && <Muted>Введите ещё букву…</Muted>}
      {history.length > 0 && (
        <View style={{ gap: 4 }}>
          <View style={styles.headRow}>
            <Text style={styles.head}>Вы искали</Text>
            <Pressable
              onPress={() => {
                void clearSearchHistory();
                setHistory([]);
              }}
              hitSlop={8}
            >
              <Muted style={{ fontSize: 12, textDecorationLine: "underline" }}>Очистить</Muted>
            </Pressable>
          </View>
          {history.map((q) => (
            <Pressable key={q} onPress={() => onPickQuery(q)} style={styles.historyRow}>
              <Ionicons name="time-outline" size={16} color={colors.faint} />
              <Txt>{q}</Txt>
            </Pressable>
          ))}
        </View>
      )}
      {top.length > 0 && (
        <View style={{ gap: 8 }}>
          <Text style={styles.head}>Популярные бренды</Text>
          <View style={[styles.chips, { paddingHorizontal: 0 }]}>
            {top.map((b) => (
              <Chip
                key={b.id}
                label={b.name}
                onPress={() =>
                  router.push({
                    pathname: "/collection",
                    params: { brand_id: b.id, title: b.name },
                  })
                }
              />
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  back: { width: 32, height: 40, alignItems: "center", justifyContent: "center" },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    paddingHorizontal: 12,
  },
  input: { flex: 1, fontFamily: fonts.sans, fontSize: 16, color: colors.ink, paddingVertical: 0 },
  block: { padding: 16, gap: 16 },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  thumb: { width: 48, height: 48, borderRadius: radius.sm, overflow: "hidden" },
  brand: { fontFamily: fonts.sans, fontSize: 11, color: colors.muted, textTransform: "uppercase" },
  price: { fontFamily: fonts.sansSemi, fontSize: 14 },
  headRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  head: {
    fontFamily: fonts.sansSemi,
    fontSize: 12,
    color: colors.muted,
    textTransform: "uppercase",
  },
  note: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  historyRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
});
