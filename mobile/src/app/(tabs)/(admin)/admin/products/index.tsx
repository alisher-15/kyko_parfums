import Ionicons from "@expo/vector-icons/Ionicons";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from "react-native";
import { Sheet } from "@/components/catalog";
import { showActions } from "@/components/admin/action-sheet";
import { AdminScreen, ChipPicker, Pill, SearchBox, confirm } from "@/components/admin/kit";
import { CameraScanner, normalizeScan, type ScanResult } from "@/components/admin/scan";
import { ProductImage } from "@/components/product";
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  IconButton,
  Loader,
  Muted,
  Notice,
  Txt,
} from "@/components/ui";
import type {
  AdminCategory,
  AdminProduct,
  ProductsBulkAction,
  ProductsBulkResult,
} from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { brandChoices } from "@/lib/brand-options";
import { fullName, sectionChoices } from "@/lib/categories";
import { XLSX, saveAndShare } from "@/lib/files";
import { GENDER_LABELS, emptyDecantsNote, isEmptyDecant, tenge, volumeLabel } from "@/lib/format";
import {
  EMPTY_FILTERS,
  MAX_PICK,
  PICK_LIMIT_TEXT,
  SORTS,
  TOGGLES,
  TYPES,
  bulkQuestion,
  costOf,
  filterChips,
  filtersQuery,
  markupLabel,
  pickAll,
  pickOne,
  withoutFilter,
  type ProductFilters,
} from "@/lib/product-admin";
import { useApi, usePages } from "@/lib/queries";
import { findScanned, type ScanHit } from "@/lib/scan-summary";
import type { Brand, Gender } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

type Filters = ProductFilters;
const EMPTY = EMPTY_FILTERS;

/** Brands in the filter before «Ещё N — уточните поиск». */
const BRANDS_SHOWN = 10;

/** How many of the folded filters («Ещё фильтры») are set. */
function rareFilters(f: Filters): number {
  return [
    f.is_active,
    f.stock_state,
    f.price_check,
    f.gender,
    f.type,
    ...TOGGLES.map((t) => f[t.key]),
  ].filter(Boolean).length;
}

export default function ProductsAdminScreen() {
  return (
    <AdminScreen title="Товары" area={null}>
      <Products />
    </AdminScreen>
  );
}

function Products() {
  const params = useLocalSearchParams<{
    backordered?: string;
    no_variants?: string;
    category_id?: string;
    stock_state?: string;
    no_cost?: string;
    not_sold?: string;
    /** «Выбор Kyko» (the home page's block of that name links here). */
    is_new?: string;
    /** A brand's products («Товары бренда» in «Бренды»). */
    brand_id?: string;
    /** A search to open with (a code several products carry, from the scan summary). */
    q?: string;
  }>();
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const [q, setQ] = useState(params.q ?? "");
  // Opened with a search (a code several products carry, from the scan summary), or given a new one.
  const [searchParam, setSearchParam] = useState(params.q);
  if (params.q !== searchParam) {
    setSearchParam(params.q);
    if (params.q) setQ(params.q);
  }
  const fromParams = (): Filters => ({
    ...EMPTY,
    no_variants: params.no_variants === "true",
    no_cost: params.no_cost === "true",
    not_sold: params.not_sold === "true",
    is_new: params.is_new === "true",
    // «Нужно заказать» is the «minus» of the stock filter; older links say backordered=true.
    stock_state:
      (["in", "few", "out", "minus"] as const).find((v) => v === params.stock_state) ??
      (params.backordered === "true" ? "minus" : ""),
    category_id: params.category_id ?? "",
    brand_id: params.brand_id ?? "",
  });
  const [filters, setFilters] = useState<Filters>(fromParams);
  // Opened again from another screen with other filters (a tile, a brand): they replace these.
  const paramsKey = JSON.stringify([
    params.backordered,
    params.no_variants,
    params.no_cost,
    params.not_sold,
    params.is_new,
    params.stock_state,
    params.category_id,
    params.brand_id,
  ]);
  const [openedWith, setOpenedWith] = useState(paramsKey);
  if (paramsKey !== openedWith) {
    setOpenedWith(paramsKey);
    setFilters(fromParams());
  }
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScanResult | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useMemo(() => ({ q, ...filtersQuery(filters) }), [q, filters]);
  const products = usePages<AdminProduct>("/admin/products", query);
  const items = useMemo(() => products.data?.pages.flatMap((p) => p.items) ?? [], [products.data]);
  const total = products.data?.pages[0]?.total;
  const brands = useApi<Brand[]>("/admin/brands");
  const chips = filterChips(filters, {
    brand: brands.data?.find((b) => String(b.id) === filters.brand_id)?.name,
    section:
      filters.category_id && tree.data
        ? fullName(tree.data, Number(filters.category_id))
        : undefined,
  });
  const active = chips.length;
  // Long press starts picking products for the bulk actions; a tap then ticks or unticks one.
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selectedFor, setSelectedFor] = useState(JSON.stringify(query));
  if (selectedFor !== JSON.stringify(query)) {
    setSelectedFor(JSON.stringify(query));
    setSelected(new Set());
  }
  const [done, setDone] = useState<string | null>(null);
  const [pickNote, setPickNote] = useState<string | null>(null);
  const toggle = (id: number) => {
    if (selected.has(id)) {
      const next = new Set(selected);
      next.delete(id);
      setSelected(next);
      return;
    }
    const next = pickOne(selected, id);
    if (next) setSelected(next);
    else setPickNote(PICK_LIMIT_TEXT);
  };

  /**
   * A barcode read by the camera: the volume that carries it opens its summary (cost, prices,
   * stock; «Открыть карточку» from there), the list keeps its search. A code no volume carries is
   * searched for: one product opens, several stay in the list (the search shows the code), none
   * is said on the camera screen, which stays open. The site's products page does the same.
   */
  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    let hit: ScanHit;
    try {
      hit = await findScanned(code);
    } catch (e) {
      return { ok: false, title: errorText(e) };
    }
    if (hit.kind === "none") {
      return { ok: false, title: "Товар не найден", detail: `Штрихкод ${code}` };
    }
    setScanning(false);
    if (hit.kind === "variant") {
      router.push({
        pathname: "/admin/products/summary",
        params: { product: hit.productId, variant: hit.variantId },
      });
      return { ok: true, title: hit.title };
    }
    if (hit.kind === "product") {
      router.push({ pathname: "/admin/products/[id]", params: { id: hit.productId } });
      return { ok: true, title: hit.title };
    }
    setQ(code);
    return { ok: true, title: `Найдено товаров: ${hit.total}` };
  };

  /** The products of the current search and filters, in the import format. */
  const exportList = async () => {
    setExporting(true);
    setError(null);
    try {
      const day = new Date().toISOString().slice(0, 10);
      await saveAndShare(
        "/admin/products/export",
        `catalog_${day}${active || q ? "_filtered" : ""}.xlsx`,
        XLSX,
        query,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          headerRight: () =>
            exporting ? (
              <ActivityIndicator color={colors.ink} style={{ width: 40 }} />
            ) : (
              <IconButton
                name="ellipsis-horizontal-circle-outline"
                label="Ещё"
                testID="products-more"
                onPress={() =>
                  showActions("Товары", [
                    {
                      label: active || q ? "Выгрузить найденное в Excel" : "Выгрузить в Excel",
                      run: () => void exportList(),
                    },
                    {
                      label: "Цены распивов",
                      run: () => router.push("/admin/products/decants"),
                    },
                  ])
                }
              />
            ),
        }}
      />
      <View style={{ padding: 16, paddingBottom: 8, gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <SearchBox
              value={q}
              onChange={setQ}
              placeholder="Название, бренд, артикул, штрихкод"
              testID="products-search"
            />
          </View>
          <Pressable
            testID="products-scan"
            accessibilityRole="button"
            accessibilityLabel="Найти товар по штрихкоду камерой"
            onPress={() => {
              setScanned(null);
              setScanning(true);
            }}
            style={styles.scan}
          >
            <Ionicons name="barcode-outline" size={22} color={colors.white} />
          </Pressable>
        </View>
        {/* «Excel» and «Распивы» are under «Ещё» in the header: four buttons didn't fit a row. */}
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <Button
            small
            kind={active ? "primary" : "outline"}
            icon="options-outline"
            title={active ? `Фильтры · ${active}` : "Фильтры"}
            onPress={() => setOpen(true)}
          />
          {/* One filled button in the row: with filters on, «Фильтры» is the filled one. */}
          <Button
            small
            kind={active ? "outline" : "primary"}
            icon="add"
            title="Товар"
            testID="product-new"
            onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: "new" } })}
          />
          {total !== undefined && (
            <Muted style={{ marginLeft: "auto", fontSize: 13 }}>{total}</Muted>
          )}
        </View>
        {chips.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 6, alignItems: "center" }}
          >
            {chips.map((c) => (
              <Pressable
                key={c.key}
                accessibilityRole="button"
                accessibilityLabel={`Убрать фильтр «${c.label}»`}
                onPress={() => setFilters(withoutFilter(filters, c.key))}
                style={styles.filterChip}
              >
                <Txt style={{ fontSize: 13 }}>{c.label}</Txt>
                <Ionicons name="close" size={14} color={colors.muted} />
              </Pressable>
            ))}
            <Button
              small
              kind="ghost"
              title="Сбросить фильтры"
              onPress={() => setFilters({ ...EMPTY, sort: filters.sort })}
            />
          </ScrollView>
        )}
        {selected.size === 0 && items.length > 0 && (
          <Muted style={{ fontSize: 12 }}>Долгое нажатие на товар — выбрать несколько.</Muted>
        )}
        {done && <Notice tone="success">{done}</Notice>}
        {pickNote && selected.size > 0 && <Notice tone="warn">{pickNote}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
      </View>
      {products.error && !products.data ? (
        <ErrorState message={products.error.message} onRetry={() => void products.refetch()} />
      ) : !products.data ? (
        <Loader />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(p) => String(p.id)}
          contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 10, flexGrow: 1 }}
          onEndReachedThreshold={0.5}
          onEndReached={() => {
            if (products.hasNextPage && !products.isFetchingNextPage) void products.fetchNextPage();
          }}
          refreshControl={
            <RefreshControl
              refreshing={products.isRefetching && !products.isFetchingNextPage}
              onRefresh={() => void products.refetch()}
              tintColor={colors.gold}
            />
          }
          ListFooterComponent={products.isFetchingNextPage ? <Loader /> : undefined}
          ListEmptyComponent={<EmptyState icon="pricetag-outline" title="Товаров не найдено" />}
          renderItem={({ item: p }) => (
            <ProductRow
              product={p}
              section={p.category_id && tree.data ? fullName(tree.data, p.category_id) : null}
              picking={selected.size > 0}
              picked={selected.has(p.id)}
              onPick={() => {
                setDone(null);
                toggle(p.id);
              }}
            />
          )}
        />
      )}
      {selected.size > 0 && (
        <BulkBar
          ids={[...selected]}
          tree={tree.data ?? []}
          allShown={items.length > 0 && items.every((p) => selected.has(p.id))}
          onAll={() => {
            // At most MAX_PICK at once: the server takes no more, and a list scrolled far is longer.
            const { picked, cut } = pickAll(items.map((p) => p.id));
            setSelected(picked);
            setPickNote(
              cut ? `Выбраны первые ${MAX_PICK}: ${PICK_LIMIT_TEXT.toLowerCase()}` : null,
            );
          }}
          onCancel={() => setSelected(new Set())}
          onDone={(message) => {
            setSelected(new Set());
            setDone(message);
            void products.refetch();
          }}
        />
      )}
      <CameraScanner
        visible={scanning}
        title="Найти товар"
        result={scanned}
        onClose={() => setScanning(false)}
        onCode={async (code) => {
          const res = await findByCode(code);
          setScanned(res);
          return res;
        }}
        onAction={(a) => {
          setScanning(false);
          a.run();
        }}
      />
      {open && (
        <FiltersSheet
          value={filters}
          onClose={() => setOpen(false)}
          onApply={(f) => {
            setFilters(f);
            setOpen(false);
          }}
        />
      )}
    </View>
  );
}

function ProductRow({
  product: p,
  section,
  picking,
  picked,
  onPick,
}: {
  product: AdminProduct;
  section: string | null;
  picking: boolean;
  picked: boolean;
  onPick: () => void;
}) {
  const stock = p.variants.reduce((s, v) => s + v.stock, 0);
  const filled = p.variants.filter((v) => !isEmptyDecant(v));
  return (
    <Pressable
      testID={`admin-product-${p.id}`}
      accessibilityRole={picking ? "checkbox" : "button"}
      accessibilityState={picking ? { checked: picked } : undefined}
      accessibilityHint={picking ? undefined : "Долгое нажатие — выбрать несколько"}
      accessibilityActions={picking ? undefined : [{ name: "pick", label: "Выбрать" }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "pick") onPick();
      }}
      onPress={() =>
        picking ? onPick() : router.push({ pathname: "/admin/products/[id]", params: { id: p.id } })
      }
      onLongPress={onPick}
      delayLongPress={350}
      style={({ pressed }) => [
        styles.row,
        picked && { borderColor: colors.gold, backgroundColor: colors.goldSoft },
        pressed && !picked && { backgroundColor: colors.cream },
      ]}
    >
      {picking && (
        <Ionicons
          name={picked ? "checkmark-circle" : "ellipse-outline"}
          size={22}
          color={picked ? colors.goldDark : colors.faint}
        />
      )}
      <ProductImage
        uri={p.image_url ?? p.variants[0]?.photo_url}
        seed={p.id}
        style={styles.thumb}
        iconSize={20}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Muted style={{ fontSize: 11 }}>
          {p.brand.name}
          {section ? ` · ${section}` : ""}
        </Muted>
        <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 15 }} numberOfLines={2}>
          {p.name}
          {p.type ? ` · ${p.type}` : ""}
        </Txt>
        {p.variants.length === 0 ? (
          <Txt style={{ fontSize: 12, color: colors.warn }}>Нет объёмов и цен</Txt>
        ) : (
          filled.slice(0, 3).map((v) => {
            // The owner's cost and markup of the volume (the products list is the owner's).
            const cost = costOf(v);
            const markup = cost ? markupLabel(cost.cost, v.retail_price) : null;
            return (
              <Muted key={v.id} style={{ fontSize: 12 }}>
                {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant)} ·{" "}
                {tenge(v.retail_price)} · {v.stock} шт.
                {cost ? ` · себест. ${tenge(cost.cost)}` : ""}
                {markup && (
                  <Txt
                    style={{
                      fontSize: 12,
                      color: markup.startsWith("−") ? colors.danger : colors.muted,
                    }}
                  >
                    {` (${markup})`}
                  </Txt>
                )}
              </Muted>
            );
          })
        )}
        {filled.length > 3 && <Muted style={{ fontSize: 12 }}>ещё {filled.length - 3}…</Muted>}
        {emptyDecantsNote(p.variants) !== "" && (
          <Muted style={{ fontSize: 12 }}>{emptyDecantsNote(p.variants)}</Muted>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
          {!p.is_active && <Pill tone="muted" label="Скрыт" />}
          {p.is_active && p.not_sold_reason && (
            <Pill tone="warn" label={`Не продаётся: ${p.not_sold_reason}`} />
          )}
          {p.is_new && <Pill tone="gold" label="Выбор Kyko" />}
          {stock < 0 && <Pill tone="warn" label="под заказ" />}
        </View>
      </View>
      {!picking && <Ionicons name="chevron-forward" size={16} color={colors.faint} />}
    </Pressable>
  );
}

/** What can be done to the picked products at once (POST /admin/products/bulk). */
function BulkBar({
  ids,
  tree,
  allShown,
  onAll,
  onCancel,
  onDone,
}: {
  ids: number[];
  tree: AdminCategory[];
  allShown: boolean;
  onAll: () => void;
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"category" | "gender" | null>(null);
  const run = async (
    action: ProductsBulkAction,
    value: string | number | boolean | null,
    what: string,
  ) => {
    setSheet(null);
    if (!(await confirm(what, `Товаров: ${ids.length}`, "Изменить"))) return;

    setBusy(true);
    setError(null);
    try {
      const r = await api<ProductsBulkResult>("/admin/products/bulk", {
        body: { ids, action, value },
      });
      const tail = r.not_sold
        ? ` · ${r.not_sold} всё ещё не продаётся (нет цены или объёмы скрыты)`
        : "";
      onDone(`Изменено товаров: ${r.updated}${tail}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.bulk} accessibilityLabel="Действия с выбранными">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Txt style={{ fontFamily: fonts.sansBold, flex: 1 }}>Выбрано: {ids.length}</Txt>
        {!allShown && <Button small kind="ghost" title="Выбрать все" onPress={onAll} />}
        <Button small kind="ghost" title="Отмена" onPress={onCancel} />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        <Button
          small
          title="Показать на сайте"
          loading={busy}
          onPress={() => void run("show", null, bulkQuestion("show", ids.length))}
        />
        <Button
          small
          kind="outline"
          title="Скрыть"
          disabled={busy}
          onPress={() => void run("hide", null, bulkQuestion("hide", ids.length))}
        />
        <Button
          small
          kind="outline"
          title="Раздел…"
          disabled={busy}
          onPress={() => setSheet("category")}
        />
        <Button
          small
          kind="outline"
          title="Пол…"
          disabled={busy}
          onPress={() => setSheet("gender")}
        />
        <Button
          small
          kind="outline"
          title="Выбор Kyko: вкл"
          disabled={busy}
          onPress={() => void run("is_new", true, bulkQuestion("is_new", ids.length, true))}
        />
        <Button
          small
          kind="outline"
          title="Выбор Kyko: выкл"
          disabled={busy}
          onPress={() => void run("is_new", false, bulkQuestion("is_new", ids.length, false))}
        />
      </ScrollView>
      {error && <Notice tone="error">{error}</Notice>}
      <Sheet visible={sheet === "category"} title="Раздел" onClose={() => setSheet(null)}>
        <View style={styles.chips}>
          {tree.map((c) => (
            <Chip
              key={c.id}
              label={fullName(tree, c.id)}
              onPress={() =>
                void run(
                  "category",
                  c.id,
                  bulkQuestion("category", ids.length, fullName(tree, c.id)),
                )
              }
            />
          ))}
        </View>
      </Sheet>
      <Sheet visible={sheet === "gender"} title="Для кого" onClose={() => setSheet(null)}>
        <View style={styles.chips}>
          {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
            <Chip
              key={g}
              label={GENDER_LABELS[g]}
              onPress={() =>
                void run("gender", g, bulkQuestion("gender", ids.length, GENDER_LABELS[g]))
              }
            />
          ))}
          <Chip
            label="Не указано"
            onPress={() => void run("gender", null, bulkQuestion("gender", ids.length, null))}
          />
        </View>
      </Sheet>
    </View>
  );
}

function FiltersSheet({
  value,
  onClose,
  onApply,
}: {
  value: Filters;
  onClose: () => void;
  onApply: (f: Filters) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Brands counted within the chosen section (its subtree; "0": products not placed).
  const { data: brands } = useApi<Brand[]>(
    "/admin/brands",
    draft.category_id ? { category_id: draft.category_id } : undefined,
  );
  const { data: tree } = useApi<AdminCategory[]>("/admin/categories");
  // The rarer filters are folded; open when one of them is set.
  const rareSet = rareFilters(draft);
  const [more, setMore] = useState(rareFilters(value) > 0);
  return (
    <Sheet
      visible
      title="Фильтры"
      onClose={onClose}
      footer={
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Button
            kind="outline"
            title="Сбросить"
            style={{ flex: 1 }}
            onPress={() => onApply({ ...EMPTY, sort: draft.sort })}
          />
          <Button title="Показать" style={{ flex: 2 }} onPress={() => onApply(draft)} />
        </View>
      }
    >
      <View style={{ gap: 16 }}>
        {/* «Раздел» and «Бренд» first: the brand search stays near the top, above the keyboard. */}
        {!!tree?.length && (
          <View style={{ gap: 8 }}>
            <Txt style={styles.group}>Раздел</Txt>
            {/* Only the sections with products, with their counts, as on the website. */}
            <ChipPicker
              value={draft.category_id || null}
              allowNone="Все"
              pinned={[{ value: "0", label: "Без раздела" }]}
              placeholder="Найти раздел"
              options={sectionChoices(tree, {
                selected: Number(draft.category_id) || null,
              }).options.map((c) => ({ value: String(c.id), label: c.label, search: c.path }))}
              onChange={(v) => setDraft({ ...draft, category_id: v ?? "" })}
            />
          </View>
        )}
        {!!brands?.length && (
          <View style={{ gap: 8 }}>
            <Txt style={styles.group}>Бренд</Txt>
            {/* Hundreds of brands: only those with products (in the chosen section), the most
                first, «Chanel · 42»; a search and the first ten, not a wall of chips. */}
            <ChipPicker
              value={draft.brand_id || null}
              allowNone="Все"
              clearable
              shown={BRANDS_SHOWN}
              placeholder="Найти бренд"
              options={brandChoices(brands, { selected: Number(draft.brand_id) || null })}
              onChange={(v) => setDraft({ ...draft, brand_id: v ?? "" })}
            />
          </View>
        )}
        <View style={{ gap: 8 }}>
          <Txt style={styles.group}>Порядок</Txt>
          <View style={styles.chips}>
            {SORTS.map((o) => (
              <Chip
                key={o.value}
                label={o.label}
                active={draft.sort === o.value}
                onPress={() => setDraft({ ...draft, sort: o.value })}
              />
            ))}
          </View>
        </View>
        <Pressable
          onPress={() => setMore(!more)}
          accessibilityRole="button"
          accessibilityState={{ expanded: more }}
          style={styles.more}
        >
          <Txt style={{ flex: 1, fontFamily: fonts.sansSemi }}>
            Ещё фильтры{rareSet > 0 ? ` · ${rareSet}` : ""}
          </Txt>
          <Ionicons name={more ? "chevron-up" : "chevron-down"} size={18} color={colors.muted} />
        </Pressable>
        {more && (
          <View style={{ gap: 16 }}>
            <View style={{ gap: 8 }}>
              <Txt style={styles.group}>На сайте</Txt>
              <View style={styles.chips}>
                {(
                  [
                    ["", "На сайте и скрытые"],
                    ["true", "На сайте"],
                    ["false", "Скрытые"],
                  ] as const
                ).map(([v, l]) => (
                  <Chip
                    key={v}
                    label={l}
                    active={draft.is_active === v}
                    onPress={() => setDraft({ ...draft, is_active: v })}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 8 }}>
              <Txt style={styles.group}>Остаток</Txt>
              <View style={styles.chips}>
                {(
                  [
                    ["", "Любой"],
                    ["in", "В наличии"],
                    ["few", "Мало (1–5 шт.)"],
                    ["out", "Нет в наличии"],
                    ["minus", "Нужно заказать (в минусе)"],
                  ] as const
                ).map(([v, l]) => (
                  <Chip
                    key={v}
                    label={l}
                    active={draft.stock_state === v}
                    onPress={() => setDraft({ ...draft, stock_state: v })}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 8 }}>
              <Txt style={styles.group}>Проверка цен</Txt>
              <View style={styles.chips}>
                {(
                  [
                    ["", "Все"],
                    ["below_cost", "Ниже себестоимости"],
                    ["markup_down", "Наценка упала"],
                    ["markup_up", "Наценка выросла"],
                  ] as const
                ).map(([v, l]) => (
                  <Chip
                    key={v}
                    label={l}
                    active={draft.price_check === v}
                    onPress={() => setDraft({ ...draft, price_check: v })}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 8 }}>
              <Txt style={styles.group}>Для кого</Txt>
              <View style={styles.chips}>
                <Chip
                  label="Все"
                  active={!draft.gender}
                  onPress={() => setDraft({ ...draft, gender: "" })}
                />
                {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
                  <Chip
                    key={g}
                    label={GENDER_LABELS[g]}
                    active={draft.gender === g}
                    onPress={() => setDraft({ ...draft, gender: g })}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 8 }}>
              <Txt style={styles.group}>Тип</Txt>
              <View style={styles.chips}>
                <Chip
                  label="Все"
                  active={!draft.type}
                  onPress={() => setDraft({ ...draft, type: "" })}
                />
                {TYPES.map((t) => (
                  <Chip
                    key={t}
                    label={t}
                    active={draft.type === t}
                    onPress={() => setDraft({ ...draft, type: t })}
                  />
                ))}
              </View>
            </View>
            {TOGGLES.map((t) => (
              <View key={t.key} style={styles.toggle}>
                <Txt style={{ flex: 1 }}>{t.label}</Txt>
                <Switch
                  value={draft[t.key]}
                  onValueChange={(v) => setDraft({ ...draft, [t.key]: v })}
                  trackColor={{ true: colors.gold, false: colors.line }}
                  thumbColor={colors.white}
                  accessibilityLabel={t.label}
                />
              </View>
            ))}
          </View>
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  scan: {
    width: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: colors.ink,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 10,
  },
  thumb: { width: 64, height: 64, borderRadius: radius.sm, overflow: "hidden" },
  group: { fontFamily: fonts.sansBold, fontSize: 13, color: colors.muted },
  more: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  filterChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  bulk: {
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
});
