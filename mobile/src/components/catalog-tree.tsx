import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { router, type Href } from "expo-router";
import { useState, type ReactNode } from "react";
import {
  LayoutAnimation,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import {
  COUNTED,
  buildTree,
  countQuery,
  genderTiles,
  type Counts,
  type Row,
  type Section,
  type Target,
} from "@/lib/catalog-tree";
import { openCategory, useCategories } from "@/lib/categories";
import { plural } from "@/lib/format";
import { useReduceMotion } from "@/lib/motion";
import { useApiAll, usePullToRefresh } from "@/lib/queries";
import type { Category, Page, ProductListItem } from "@/lib/types";
import { colors, fonts, radius, space } from "@/theme";
import { EntryTile, TILE_GAP, tileRequests, titleFit } from "./home";
import { useTabBarInset } from "./tab-stack";
import { ErrorState, Loader, Title } from "./ui";

/**
 * The «Каталог» tab's first screen: the catalog's sections as its first level, not one more tap
 * away (Baymard, for phones). The search on top (the home screen's: it opens the search screen),
 * «Для кого» (the genders: a filter, so a tile leads to the whole catalog for her, for him,
 * unisex), the perfume block open with its counts, the other, small sections folded below it
 * (a section with groups unfolds in place), then all brands and all products. The pure part is
 * lib/catalog-tree.ts. A search from the home screen shows the product grid instead
 * (app/(tabs)/(catalog)/catalog.tsx).
 */
export function CatalogTree() {
  const tabInset = useTabBarInset();
  const { width, fontScale } = useWindowDimensions();
  const queryClient = useQueryClient();
  const categories = useCategories();
  // The same requests as the home screen's «С чего начнём?» tiles: one cached answer for both.
  const pages = useApiAll<Page<ProductListItem>>(tileRequests(COUNTED));
  const { refreshing, onRefresh } = usePullToRefresh(() =>
    Promise.all([
      categories.refetch(),
      ...COUNTED.map((e) =>
        queryClient.invalidateQueries({
          queryKey: ["/products", countQuery(e.params)],
          exact: true,
        }),
      ),
    ]),
  );

  // Without the sections (an error), the screen still offers its own entries.
  const nodes = categories.data ?? (categories.isError ? [] : undefined);
  const refresh = (
    <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} />
  );
  if (!nodes || !pages) return <Loader />;
  if (!categories.data && pages.every((p) => p === null)) {
    return (
      <ErrorState
        message={categories.error?.message ?? "Нет связи с магазином."}
        onRetry={onRefresh}
      />
    );
  }

  const counts: Counts = Object.fromEntries(COUNTED.map((e, i) => [e.key, pages[i]?.total]));
  const byKey = new Map(COUNTED.map((e, i) => [e.key, pages[i]]));
  const tree = buildTree(nodes, counts);
  const genders = genderTiles(counts);

  // Three tiles in a row, as on the home screen: the screen less the panel's margins and padding.
  const inner = Math.min(width, 1100) - 2 * 16 - 2 * 14;
  const size = Math.floor((inner - 2 * TILE_GAP - 1) / 3);
  const titleStyle = titleFit(
    genders.map((g) => g.title),
    size - 20,
    fontScale,
  );

  return (
    <ScrollView
      testID="catalog-tree"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: space.xl + tabInset }}
      scrollIndicatorInsets={{ bottom: tabInset }}
      refreshControl={refresh}
    >
      <Pressable
        testID="catalog-tree-search"
        accessibilityRole="search"
        accessibilityLabel="Поиск по аромату или бренду"
        onPress={() => router.push("/search")}
        style={({ pressed }) => [styles.search, pressed && { opacity: 0.8 }]}
      >
        <Ionicons name="search-outline" size={18} color={colors.muted} />
        <Text style={styles.searchText} numberOfLines={1}>
          Аромат, бренд или нота
        </Text>
      </Pressable>

      {genders.length > 0 && (
        <LinearGradient colors={[colors.deep, colors.velvet]} style={styles.panel}>
          <Title style={styles.panelTitle}>Для кого</Title>
          <View style={styles.tiles}>
            {genders.map((g) => {
              const data = byKey.get(g.key);
              return (
                data && (
                  <EntryTile
                    key={g.key}
                    tile={{ key: g.key, title: g.title, params: g.params }}
                    data={data}
                    size={size}
                    titleStyle={titleStyle}
                  />
                )
              );
            })}
          </View>
        </LinearGradient>
      )}

      <Group>
        <Fold title={tree.perfumeTitle} initiallyOpen testID="catalog-tree-perfume">
          {tree.perfume.map((r) => (
            <RowView key={r.key} row={r} nodes={nodes} />
          ))}
        </Fold>
      </Group>

      {tree.sections.length > 0 && (
        <Group>
          {tree.sections.map((s, i) => (
            <SectionView key={s.id} section={s} nodes={nodes} first={i === 0} />
          ))}
        </Group>
      )}

      <Group>
        <Line
          first
          title="Все бренды"
          icon="ribbon-outline"
          onPress={() => router.push("/brands" as Href)}
        />
        <Line
          title="Все товары"
          icon="grid-outline"
          count={tree.total}
          onPress={() => open({ kind: "products", title: "Все товары", params: {} }, nodes)}
        />
      </Group>
    </ScrollView>
  );
}

function open(target: Target, nodes: Category[]) {
  if (target.kind === "products") {
    router.push({ pathname: "/collection", params: { ...target.params, title: target.title } });
  } else {
    openCategory(nodes, { id: target.id, name: target.name });
  }
}

/**
 * Folding and unfolding in place: the rows below slide to make room and the new ones fade in
 * (LayoutAnimation, part of React Native: no new package, so installed apps get it over the
 * air). With «Reduce Motion» it simply changes.
 */
function useFold(initiallyOpen = false) {
  const [isOpen, setOpen] = useState(initiallyOpen);
  const reduce = useReduceMotion();
  const toggle = () => {
    if (!reduce)
      LayoutAnimation.configureNext(LayoutAnimation.create(220, "easeInEaseOut", "opacity"));
    setOpen((o) => !o);
  };
  return { isOpen, toggle };
}

/** A white group of rows, like the system's grouped lists. */
function Group({ children }: { children: ReactNode }) {
  return <View style={styles.group}>{children}</View>;
}

/** The perfume block: its heading folds it, and it starts open. */
function Fold({
  title,
  initiallyOpen,
  testID,
  children,
}: {
  title: string;
  initiallyOpen?: boolean;
  testID?: string;
  children: ReactNode;
}) {
  const { isOpen, toggle } = useFold(initiallyOpen);
  return (
    <View testID={testID}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        accessibilityLabel={title}
        onPress={toggle}
        style={({ pressed }) => [styles.foldHead, pressed && styles.pressed]}
      >
        <Title style={{ flex: 1, fontSize: 21, lineHeight: 26 }}>{title}</Title>
        <Ionicons name={isOpen ? "chevron-up" : "chevron-down"} size={20} color={colors.muted} />
      </Pressable>
      {isOpen && children}
    </View>
  );
}

/** A section other than perfume: unfolds to «Все товары раздела» and its groups, or opens its products. */
function SectionView({
  section: s,
  nodes,
  first,
}: {
  section: Section;
  nodes: Category[];
  first: boolean;
}) {
  const { isOpen, toggle } = useFold();
  if (s.rows.length === 0) {
    return (
      <Line
        first={first}
        title={s.name}
        count={s.count}
        testID={`catalog-section-${s.id}`}
        onPress={() =>
          open({ kind: "products", title: s.name, params: { category_id: s.id } }, nodes)
        }
      />
    );
  }
  return (
    <View>
      <Line
        first={first}
        title={s.name}
        count={s.count}
        expanded={isOpen}
        testID={`catalog-section-${s.id}`}
        onPress={toggle}
      />
      {isOpen && (
        <View style={styles.inner}>
          {s.rows.map((r) => (
            <RowView key={r.key} row={r} nodes={nodes} inset />
          ))}
        </View>
      )}
    </View>
  );
}

function RowView({
  row,
  nodes,
  first,
  inset,
}: {
  row: Row;
  nodes: Category[];
  first?: boolean;
  inset?: boolean;
}) {
  return (
    <Line
      first={first}
      inset={inset}
      title={row.title}
      note={row.note}
      count={row.count}
      testID={`catalog-row-${row.key}`}
      onPress={() => open(row.target, nodes)}
    />
  );
}

/**
 * A row: the name, a note under it, the count on the right and a chevron (down / up when the
 * row unfolds in place). The row's background answers the finger, as the app's list rows do.
 */
function Line({
  title,
  note,
  count,
  icon,
  expanded,
  first,
  inset,
  testID,
  onPress,
}: {
  title: string;
  note?: string;
  count?: number | null;
  icon?: "ribbon-outline" | "grid-outline";
  /** Set: the row folds and unfolds instead of opening a list. */
  expanded?: boolean;
  first?: boolean;
  inset?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const unit = (n: number) => `${n} ${plural(n, "товар", "товара", "товаров")}`;
  const folds = expanded !== undefined;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={count != null ? `${title}, ${unit(count)}` : title}
      accessibilityState={folds ? { expanded } : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        inset && styles.rowInset,
        !first && styles.rowLine,
        pressed && styles.pressed,
      ]}
    >
      {icon && <Ionicons name={icon} size={20} color={colors.gold} />}
      <View style={{ flex: 1 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        {!!note && <Text style={styles.rowNote}>{note}</Text>}
      </View>
      {count != null && <Text style={styles.count}>{count}</Text>}
      <Ionicons
        name={folds ? (expanded ? "chevron-up" : "chevron-down") : "chevron-forward"}
        size={18}
        color={colors.faint}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 48,
    marginHorizontal: 16,
    paddingHorizontal: 16,
    borderRadius: radius.sm,
    backgroundColor: colors.white,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.field,
  },
  searchText: { flex: 1, fontFamily: fonts.sans, fontSize: 16, color: colors.muted },
  // «Для кого»: a velvet panel with white tiles on it, as «С чего начнём?» on the home screen.
  panel: {
    marginHorizontal: 16,
    marginTop: space.l,
    padding: 14,
    paddingTop: 16,
    borderRadius: radius.lg,
  },
  panelTitle: { color: colors.pearl, fontSize: 21, lineHeight: 26, marginBottom: 12 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: TILE_GAP },
  group: {
    marginHorizontal: 16,
    marginTop: space.l,
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
  },
  foldHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
  },
  inner: { backgroundColor: colors.cream },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  rowInset: { paddingLeft: 28 },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  pressed: { backgroundColor: colors.goldSoft },
  rowTitle: { fontFamily: fonts.sansSemi, fontSize: 15, color: colors.ink },
  rowNote: { fontFamily: fonts.sans, fontSize: 12, color: colors.muted, marginTop: 1 },
  count: { fontFamily: fonts.sans, fontSize: 13, color: colors.muted },
});
