import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Switch, View } from "react-native";
import { Sheet } from "@/components/catalog";
import { AdminScreen, ChipPicker, Pill, SearchBox } from "@/components/admin/kit";
import { CameraScanner, normalizeScan, type ScanResult } from "@/components/admin/scan";
import { ProductImage } from "@/components/product";
import { Button, Chip, EmptyState, ErrorState, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { AdminCategory, AdminProduct } from "@/lib/admin-types";
import { errorText } from "@/lib/api";
import { brandChoices } from "@/lib/brand-options";
import { fullName, sectionChoices } from "@/lib/categories";
import { XLSX, saveAndShare } from "@/lib/files";
import { emptyDecantsNote, isEmptyDecant, tenge, volumeLabel } from "@/lib/format";
import { useApi, usePages } from "@/lib/queries";
import { findScanned, type ScanHit } from "@/lib/scan-summary";
import type { Brand } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

/** Brands in the filter before «Ещё N — уточните поиск». */
const BRANDS_SHOWN = 10;

type PriceCheck = "" | "below_cost" | "markup_down" | "markup_up";

interface Filters {
  brand_id: string;
  /** A section or group with everything in it; "0" = products not placed anywhere. */
  category_id: string;
  is_active: "" | "true" | "false";
  price_check: PriceCheck;
  /** «few» 1–5 left, «out» none, «minus» owed to customers. */
  stock_state: "" | "few" | "out" | "minus";
  no_cost: boolean;
  no_variants: boolean;
  is_new: boolean;
  no_photo: boolean;
  no_barcode: boolean;
}

const EMPTY: Filters = {
  brand_id: "",
  category_id: "",
  is_active: "",
  price_check: "",
  stock_state: "",
  no_cost: false,
  no_variants: false,
  is_new: false,
  no_photo: false,
  no_barcode: false,
};

const TOGGLES: {
  key: "no_variants" | "is_new" | "no_photo" | "no_barcode" | "no_cost";
  label: string;
}[] = [
  { key: "no_cost", label: "В наличии без себестоимости" },
  { key: "no_variants", label: "Без цен / объёмов" },
  { key: "is_new", label: "Выбор Kyko" },
  { key: "no_photo", label: "Без фото" },
  { key: "no_barcode", label: "Без штрихкода" },
];

/** How many of the folded filters («Ещё фильтры») are set. */
function rareFilters(f: Filters): number {
  return [f.is_active, f.stock_state, f.price_check, ...TOGGLES.map((t) => f[t.key])].filter(
    Boolean,
  ).length;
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
    /** «Выбор Kyko» (the home page's block of that name links here). */
    is_new?: string;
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
  const [filters, setFilters] = useState<Filters>({
    ...EMPTY,
    no_variants: params.no_variants === "true",
    no_cost: params.no_cost === "true",
    is_new: params.is_new === "true",
    // «Нужно заказать» is the «minus» of the stock filter; older links say backordered=true.
    stock_state:
      (["few", "out", "minus"] as const).find((v) => v === params.stock_state) ??
      (params.backordered === "true" ? "minus" : ""),
    category_id: params.category_id ?? "",
  });
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScanResult | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useMemo(
    () => ({
      q,
      brand_id: filters.brand_id,
      category_id: filters.category_id,
      is_active: filters.is_active,
      price_check: filters.price_check,
      stock_state: filters.stock_state,
      no_cost: filters.no_cost,
      no_variants: filters.no_variants,
      is_new: filters.is_new,
      no_photo: filters.no_photo,
      no_barcode: filters.no_barcode,
    }),
    [q, filters],
  );
  const products = usePages<AdminProduct>("/admin/products", query);
  const items = useMemo(() => products.data?.pages.flatMap((p) => p.items) ?? [], [products.data]);
  const total = products.data?.pages[0]?.total;
  const active =
    (filters.brand_id ? 1 : 0) +
    (filters.category_id ? 1 : 0) +
    (filters.is_active ? 1 : 0) +
    (filters.price_check ? 1 : 0) +
    (filters.stock_state ? 1 : 0) +
    TOGGLES.filter((t) => filters[t.key]).length;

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
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <Button
            small
            kind={active ? "primary" : "outline"}
            icon="options-outline"
            title={active ? `Фильтры · ${active}` : "Фильтры"}
            onPress={() => setOpen(true)}
          />
          <Button
            small
            kind="outline"
            icon="share-outline"
            title="Excel"
            loading={exporting}
            onPress={() => void exportList()}
          />
          <Button
            small
            icon="add"
            title="Товар"
            testID="product-new"
            onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: "new" } })}
          />
          {total !== undefined && (
            <Muted style={{ marginLeft: "auto", fontSize: 13 }}>{total}</Muted>
          )}
        </View>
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
            />
          )}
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

function ProductRow({ product: p, section }: { product: AdminProduct; section: string | null }) {
  const stock = p.variants.reduce((s, v) => s + v.stock, 0);
  return (
    <Pressable
      testID={`admin-product-${p.id}`}
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: p.id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.cream }]}
    >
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
          p.variants
            .filter((v) => !isEmptyDecant(v))
            .slice(0, 3)
            .map((v) => (
              <Muted key={v.id} style={{ fontSize: 12 }}>
                {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant)} ·{" "}
                {tenge(v.retail_price)} · {v.stock} шт.
              </Muted>
            ))
        )}
        {p.variants.filter((v) => !isEmptyDecant(v)).length > 3 && (
          <Muted style={{ fontSize: 12 }}>
            ещё {p.variants.filter((v) => !isEmptyDecant(v)).length - 3}…
          </Muted>
        )}
        {emptyDecantsNote(p.variants) !== "" && (
          <Muted style={{ fontSize: 12 }}>{emptyDecantsNote(p.variants)}</Muted>
        )}
        <View style={{ flexDirection: "row", gap: 6, marginTop: 2 }}>
          {!p.is_active && <Pill tone="muted" label="Скрыт" />}
          {p.is_new && <Pill tone="gold" label="Выбор Kyko" />}
          {stock < 0 && <Pill tone="warn" label="под заказ" />}
        </View>
      </View>
      <Ionicons name="chevron-forward" size={16} color={colors.faint} />
    </Pressable>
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
            onPress={() => onApply(EMPTY)}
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
