import Ionicons from "@expo/vector-icons/Ionicons";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router, type Href } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import {
  FlatList,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type TextStyle,
} from "react-native";
import { countQuery } from "@/lib/catalog-tree";
import { childrenOf, openCategory, useCategories } from "@/lib/categories";
import { assetUrl } from "@/lib/config";
import { CONTACTS, WHATSAPP, YOUTUBE, whatsappAbout } from "@/lib/contacts";
import { useCurrency } from "@/lib/currency";
import { plural, tenge } from "@/lib/format";
import type { Tryout } from "@/lib/home-model";
import type { Query } from "@/lib/query";
import { haptic } from "@/lib/motion";
import { useApi, useApiAll, type ProductFilters } from "@/lib/queries";
import { useRecentlyViewed } from "@/lib/recent";
import { prefs } from "@/lib/storage";
import type { Brand, Page, ProductListItem } from "@/lib/types";
import { colors, fonts, radius, space, type } from "@/theme";
import { openCatalogSections } from "./jewel";
import { ProductCard } from "./product";
import { Eyebrow, Muted, Pearl, PressScale, Title, Txt, withTenge } from "./ui";

// The home screen's blocks, as on the website (frontend/src/app/home-sections.tsx): trust,
// «С чего начнём?», «Хиты продаж», «Тестеры», «Распивы», «Выбор Kyko», «Подарок по бюджету»,
// advice in WhatsApp, «Вы смотрели», the top brands in one line. The home screen puts them in the
// owner's order (lib/home-blocks.ts); a block with a heading takes the owner's `title` and
// `subtitle` instead of its own when given (null or nothing: its own). Set in the jewel box
// style: velvet and cherry, mother-of-pearl, bottles on studio backdrops.

type Params = Record<string, string | number>;

/** The owner's wording of a block's heading and the line under it («Главная страница»). */
export interface Heading {
  title?: string | null;
  subtitle?: string | null;
}

/** Opens part of the catalog (the collection screen) with these filters and this title. */
function openCollection(title: string, params: Params) {
  router.push({ pathname: "/collection", params: { ...params, title } });
}

export function Section({
  title,
  hint,
  more,
  moreLabel = "Все",
  children,
}: {
  title: string;
  hint?: string;
  more?: () => void;
  moreLabel?: string;
  children: ReactNode;
}) {
  return (
    <View style={{ marginTop: space.xxl }}>
      <View style={styles.sectionHead}>
        <View style={{ flex: 1 }}>
          <Title>{title}</Title>
          {!!hint && <Muted style={{ fontSize: 13, marginTop: 2 }}>{hint}</Muted>}
        </View>
        {more && (
          <PressScale accessibilityRole="link" onPress={more} hitSlop={8}>
            <Txt style={styles.more}>{moreLabel}</Txt>
          </PressScale>
        )}
      </View>
      {children}
    </View>
  );
}

function Rail({
  items,
  card = (p) => <ProductCard product={p} width={RAIL_CARD} compact />,
}: {
  items: ProductListItem[];
  card?: (p: ProductListItem) => ReactNode;
}) {
  return (
    <FlatList
      horizontal
      data={items}
      keyExtractor={(p) => String(p.id)}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 16, gap: 14 }}
      renderItem={({ item }) => <>{card(item)}</>}
    />
  );
}

const TRUST: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  text: string;
  href?: string;
}[] = [
  {
    icon: "shield-checkmark-outline",
    title: "100% оригинал",
    text: "только оригинальная парфюмерия",
    href: YOUTUBE,
  },
  { icon: "car-outline", title: "Доставка по Казахстану", text: "способ подберём под вас" },
  {
    icon: "logo-whatsapp",
    title: "Заказ — в WhatsApp",
    text: "подтвердим наличие, оплату и доставку",
    href: WHATSAPP,
  },
  {
    icon: "sparkles-outline",
    title: "Подберём аромат",
    text: "бесплатная консультация",
    href: whatsappAbout("Здравствуйте! Помогите подобрать аромат"),
  },
];

/** Why buy here: originals, delivery, the order in WhatsApp, advice. One row that scrolls. */
export function TrustRow() {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: 16, gap: 10 }}
      style={{ marginTop: 16 }}
    >
      {TRUST.map((t) => (
        <PressScale
          key={t.title}
          disabled={!t.href}
          accessibilityRole={t.href ? "link" : undefined}
          onPress={() => t.href && void Linking.openURL(t.href)}
          style={styles.trust}
        >
          <View style={styles.trustIcon}>
            <Ionicons name={t.icon} size={18} color={colors.velvet} />
          </View>
          <View>
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 13 }}>{t.title}</Txt>
            <Muted style={{ fontSize: 11 }}>{t.text}</Muted>
          </View>
        </PressScale>
      ))}
    </ScrollView>
  );
}

export interface StartTile {
  key: string;
  title: string;
  params: Params;
  note?: (total: number) => string;
  /** A section's own picture (set in «Разделы»), instead of its most popular product's. */
  image?: string | null;
  /** The mother-of-pearl tile (testers), standing out among the white ones. */
  accent?: boolean;
  /** Instead of opening the collection with `params`. */
  onPress?: () => void;
}

/** The tiles that are always offered; those with no products are left out. */
const FIXED_TILES: StartTile[] = [
  { key: "female", title: "Для неё", params: { gender: "female" } },
  { key: "male", title: "Для него", params: { gender: "male" } },
  { key: "unisex", title: "Унисекс", params: { gender: "unisex" } },
  {
    key: "tester",
    title: "Тестеры",
    params: { tester: "true" },
    note: () => "дешевле флакона",
    accent: true,
  },
  { key: "decant", title: "Распивы", params: { decant: "true" } },
  { key: "top", title: "Ниша и люкс", params: { top: "true" } },
];

/** Each tile's count and picture: its most popular product (a query of one, sorted by sales). */
export const tileRequests = (tiles: Pick<StartTile, "params">[]) =>
  tiles.map((t) => ({ path: "/products", query: countQuery(t.params) }));

// How many tiles the block showed last time, so the placeholders take the same room and the
// block doesn't change size when it appears.
const TILES_KEY = "kyko.start-tiles";
const DEFAULT_TILES = 6;

// Playfair's letters in the tiles' long words («Аксессуары», «Косметички») take about 0.66 of
// the font size.
const SERIF_LETTER = 0.66;

/**
 * The tiles' title size, one for the whole grid: 16 pt, smaller when the longest word
 * («Аксессуары», «Косметички») would not fit a tile's width and break in the middle. The phone's
 * larger text setting counts too.
 */
export function titleFit(titles: string[], width: number, fontScale: number) {
  const longest = Math.max(1, ...titles.flatMap((t) => t.split(/\s+/).map((w) => w.length)));
  const fontSize = Math.max(
    12,
    Math.min(16, Math.floor(width / (longest * SERIF_LETTER * fontScale))),
  );
  return { fontSize, lineHeight: Math.ceil(fontSize * 1.2) };
}

/**
 * A way into the catalog with its count and a picture: the section's own, else a photo of its
 * most popular product.
 */
export function EntryTile({
  tile,
  data,
  size,
  titleStyle,
}: {
  tile: StartTile;
  data: Page<ProductListItem>;
  /** The tile's side in points: the grid works it out from the screen's width. */
  size: number;
  titleStyle: TextStyle;
}) {
  const image = assetUrl(tile.image || data.items[0]?.image_url);
  return (
    <PressScale
      accessibilityRole="link"
      accessibilityLabel={tile.title}
      onPress={tile.onPress ?? (() => openCollection(tile.title, tile.params))}
      style={[
        styles.entry,
        { width: size, height: size },
        tile.accent && { backgroundColor: colors.champagne },
      ]}
    >
      <Text style={[styles.entryTitle, titleStyle]}>{tile.title}</Text>
      <Text style={styles.entryNote}>
        {tile.note
          ? tile.note(data.total)
          : `${data.total} ${plural(data.total, "аромат", "аромата", "ароматов")}`}
      </Text>
      {image && (
        <View style={styles.entryPic}>
          <Image
            source={image}
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            contentPosition="right bottom"
            accessibilityIgnoresInvertColors
          />
        </View>
      )}
    </PressScale>
  );
}

/**
 * «С чего начнём?»: for her, for him, unisex, testers, decants, niche, then the catalog's other sections
 * (sets, make-up…) as they appear. Three in a row, on a velvet panel of their own. As on the
 * website, the block appears whole once every tile's count has come back (a tile with no
 * products is left out), with as many placeholders as it had tiles last time until then.
 */
export function StartGrid({ title, subtitle }: Heading = {}) {
  const { width, fontScale } = useWindowDimensions();
  const categories = useCategories();
  // Without the sections (an error), the block still shows its own tiles.
  const tree = categories.data ?? (categories.isError ? [] : undefined);
  const sections = tree ? childrenOf(tree, null) : [];
  const perfume = sections.find((c) => c.kind === "perfume");
  const sectionTiles: StartTile[] | null = tree
    ? sections
        .filter((c) => c !== perfume)
        .map((c) => ({
          key: `category-${c.id}`,
          title: c.name,
          params: { category_id: c.id },
          note: (n: number) => `${n} ${plural(n, "товар", "товара", "товаров")}`,
          image: c.image_url,
          onPress: () => openCategory(tree, c),
        }))
    : null;
  // The fixed tiles are asked at once, the sections' as soon as the tree is here.
  const fixed = useApiAll<Page<ProductListItem>>(tileRequests(FIXED_TILES));
  const own = useApiAll<Page<ProductListItem>>(sectionTiles && tileRequests(sectionTiles));
  const remembered = useQuery({
    queryKey: ["prefs", TILES_KEY],
    queryFn: () => prefs.get<number>(TILES_KEY, DEFAULT_TILES),
    staleTime: Infinity,
  }).data;

  const shown =
    fixed && own && sectionTiles
      ? [...FIXED_TILES, ...sectionTiles].flatMap((tile, i) => {
          const data = [...fixed, ...own][i];
          return data && data.total > 0 ? [{ tile, data }] : [];
        })
      : null;
  const count = shown?.length;
  useEffect(() => {
    if (count !== undefined) void prefs.set(TILES_KEY, count);
  }, [count]);

  // Three tiles in a row on phones, more on tablets. The side is worked out here, not as a
  // percentage: a percentage of a wrapping row left a third of the row empty on Android.
  const cols = width >= 700 ? 6 : width >= 520 ? 4 : 3;
  // The screen less the panel's margins and padding on each side.
  const inner = Math.min(width, 1100) - 2 * 16 - 2 * 14;
  // Rounded down, and a point spare, so the last tile of a row never wraps.
  const size = Math.floor((inner - (cols - 1) * TILE_GAP - 1) / cols);
  const placeholders = Math.min(Math.max(remembered ?? DEFAULT_TILES, 1), 24);
  // The tile's padding on each side is 10.
  const titleStyle = titleFit(shown?.map(({ tile }) => tile.title) ?? [], size - 20, fontScale);
  return (
    <LinearGradient colors={[colors.deep, colors.velvet]} style={styles.start} testID="start-grid">
      <View style={styles.startHead}>
        <View style={{ flex: 1 }}>
          <Title style={{ color: colors.pearl }}>{title || "С чего начнём?"}</Title>
          {!!subtitle && <Text style={styles.bandHint}>{subtitle}</Text>}
        </View>
        <PressScale accessibilityRole="link" onPress={openCatalogSections} hitSlop={8}>
          <Txt style={[styles.more, { color: colors.champagne }]}>Все категории</Txt>
        </PressScale>
      </View>
      <View style={styles.grid} accessibilityState={{ busy: !shown }}>
        {shown
          ? shown.map(({ tile, data }) => (
              <EntryTile
                key={tile.key}
                tile={tile}
                data={data}
                size={size}
                titleStyle={titleStyle}
              />
            ))
          : Array.from({ length: placeholders }, (_, i) => (
              <View
                key={i}
                style={[styles.entry, { width: size, height: size }, styles.placeholder]}
              />
            ))}
      </View>
    </LinearGradient>
  );
}

/** «Хиты продаж»: the most bought lately, with how many times; before any sales, «Популярное». */
export function Hits({ title: own, subtitle }: Heading = {}) {
  const { data } = useApi<Page<ProductListItem>>("/products", { sort: "popular", page_size: 12 });
  if (!data || data.total === 0) return null;
  const sales = data.items.some((p) => (p.sold ?? 0) > 0);
  const title = own || (sales ? "Хиты продаж" : "Популярное");
  return (
    <Section
      title={title}
      hint={subtitle || (sales ? "Что чаще всего покупают у нас" : undefined)}
      more={() => openCollection(title, { sort: "popular" })}
    >
      <Rail
        items={data.items}
        card={(p) => (
          <ProductCard
            product={p}
            width={RAIL_CARD}
            compact
            note={(p.sold ?? 0) >= 3 ? `Купили ${p.sold} раз` : undefined}
          />
        )}
      />
    </Section>
  );
}

// «Тестеры» and «Распивы»: the two ways to try a perfume for less. Each is a block of its own in
// the owner's constructor; when both are shown, the home screen draws them as one row with a
// switch (TestersAndDecants, placed by lib/home-model.ts homePlan).

/** What each of the two shows: its request, its own wording, and where «Все» leads. */
const TRYOUTS: Record<
  Tryout,
  { label: string; title: string; hint: string; query: Query; params: Params }
> = {
  testers: {
    label: "Тестеры",
    title: "Тестеры — тот же аромат дешевле",
    hint: "Оригинальный парфюм в простой упаковке: без крышки или коробки",
    query: { tester: true, sort: "popular", page_size: 12 },
    params: { tester: "true" },
  },
  decants: {
    label: "Распивы",
    title: "Распивы — попробовать аромат",
    hint: "Оригинальный парфюм в маленьком атомайзере",
    query: { decant: true, sort: "popular", page_size: 12 },
    params: { decant: "true" },
  },
};

/** The products of one of the two; an empty list when the shop shows none or can't answer. */
function useTryout(kind: Tryout): ProductListItem[] | undefined {
  const { data, isError } = useApi<Page<ProductListItem>>("/products", TRYOUTS[kind].query);
  return data ? data.items : isError ? [] : undefined;
}

const openTryout = (kind: Tryout) => openCollection(TRYOUTS[kind].label, TRYOUTS[kind].params);

/** A row of tester cards (the saving against the bottle) or decant cards (the smallest pour). */
function TryoutRail({
  kind,
  items,
  dark,
}: {
  kind: Tryout;
  items: ProductListItem[];
  dark?: boolean;
}) {
  return (
    <Rail
      items={items}
      card={(p) => (
        <ProductCard
          product={p}
          width={RAIL_CARD}
          compact
          tester={kind === "testers"}
          decant={kind === "decants"}
          dark={dark}
        />
      )}
    />
  );
}

/** The velvet band's heading: the title and the line under it, «Все» on the right. */
function BandHead({ title, hint, more }: { title: string; hint: string; more: () => void }) {
  return (
    <View style={styles.sectionHead}>
      <View style={{ flex: 1 }}>
        <Title style={{ color: colors.pearl }}>{title}</Title>
        <Text style={styles.bandHint}>{hint}</Text>
      </View>
      <PressScale accessibilityRole="link" hitSlop={8} onPress={more}>
        <Txt style={[styles.more, { color: colors.champagne }]}>Все</Txt>
      </PressScale>
    </View>
  );
}

/**
 * «Распивы»: a perfume poured into a small atomizer, to try it or take it along; the cheapest
 * decant's price and the sizes (the website's HomeDecants). No block while the shop shows none.
 */
export function Decants({ title, subtitle }: Heading = {}) {
  const items = useTryout("decants");
  if (!items?.length) return null;
  return (
    <Section
      title={title || TRYOUTS.decants.title}
      hint={subtitle || TRYOUTS.decants.hint}
      more={() => openTryout("decants")}
    >
      <TryoutRail kind="decants" items={items} />
    </Section>
  );
}

/** «Тестеры»: the same perfume cheaper, the tester's price next to the bottle's. A velvet band. */
export function Testers({ title, subtitle }: Heading = {}) {
  const items = useTryout("testers");
  if (!items?.length) return null;
  return (
    <LinearGradient colors={[colors.deep, colors.velvet]} style={styles.band}>
      <BandHead
        title={title || TRYOUTS.testers.title}
        hint={subtitle || TRYOUTS.testers.hint}
        more={() => openTryout("testers")}
      />
      <TryoutRail kind="testers" items={items} dark />
    </LinearGradient>
  );
}

/**
 * «Тестеры» and «Распивы» in one velvet band with a switch between them, when the owner shows
 * both: the heading (the owner's wording of the chosen one, else its own), «Все» to the chosen
 * collection, and its row. The band stays velvet for both, so the row doesn't jump when
 * switched. Opens on `first`, the one higher in the owner's order. When the shop has products
 * for only one of the two, that one is drawn alone as its own block; nothing until both answered.
 */
export function TestersAndDecants({
  testers,
  decants,
  first = "testers",
}: {
  testers: Heading;
  decants: Heading;
  first?: Tryout;
}) {
  // Until the buyer picks one, it follows `first` (the owner's order can arrive after the row).
  const [picked, setPicked] = useState<Tryout | null>(null);
  const active = picked ?? first;
  const testerItems = useTryout("testers");
  const decantItems = useTryout("decants");
  if (!testerItems || !decantItems) return null;
  if (!decantItems.length) return <Testers title={testers.title} subtitle={testers.subtitle} />;
  if (!testerItems.length) return <Decants title={decants.title} subtitle={decants.subtitle} />;
  const heading = active === "testers" ? testers : decants;
  return (
    <LinearGradient colors={[colors.deep, colors.velvet]} style={styles.band} testID="tryouts">
      <BandHead
        title={heading.title || TRYOUTS[active].title}
        hint={heading.subtitle || TRYOUTS[active].hint}
        more={() => openTryout(active)}
      />
      <View style={styles.tryoutSwitch} accessibilityRole="tablist">
        {(["testers", "decants"] as const).map((kind) => {
          const on = kind === active;
          return (
            <PressScale
              key={kind}
              testID={`tryouts-${kind}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              hitSlop={6}
              onPress={() => {
                if (on) return;
                haptic.select();
                setPicked(kind);
              }}
              style={[styles.tryoutPill, on && styles.tryoutPillOn]}
            >
              <Text style={[styles.tryoutText, on && { color: colors.velvet }]}>
                {TRYOUTS[kind].label}
              </Text>
            </PressScale>
          );
        })}
      </View>
      {/* A new list for each, so the row starts from its first card again. */}
      <TryoutRail
        key={active}
        kind={active}
        items={active === "testers" ? testerItems : decantItems}
        dark
      />
    </LinearGradient>
  );
}

/**
 * «Выбор Kyko»: the products the shop recommends, marked in the admin panel (the latest marked
 * first), as on the website. No block while none are.
 */
export function Choice({ title, subtitle }: Heading = {}) {
  const { data } = useApi<Page<ProductListItem>>("/products", {
    is_new: true,
    sort: "new",
    page_size: 12,
  });
  if (!data?.items.length) return null;
  return (
    <Section
      title={title || "Выбор Kyko"}
      hint={subtitle || "Что мы советуем сами"}
      more={() => openCollection("Выбор Kyko", { is_new: "true", sort: "new" })}
    >
      <Rail items={data.items} />
    </Section>
  );
}

// The amounts are tenge (the filter's); with ₸ / $ on dollars the tile shows them in dollars.
const BUDGETS: { label: string; amount: number; params: Params; dark?: boolean }[] = [
  { label: "до", amount: 30000, params: { max_price: 30000 } },
  { label: "до", amount: 60000, params: { max_price: 60000 } },
  { label: "до", amount: 100000, params: { max_price: 100000 } },
  { label: "от", amount: 100000, params: { min_price: 100000 }, dark: true },
];

function BudgetTile({ label, amount, params, dark }: (typeof BUDGETS)[number]) {
  const { currency, rate } = useCurrency();
  // Whole dollars on a tile: «до $60», not «до $60.24».
  const value =
    currency === "USD" && rate
      ? `$${Math.round(amount / rate).toLocaleString("en-US")}`
      : tenge(amount);
  const { data } = useApi<Page<ProductListItem>>("/products", {
    ...params,
    sort: "popular",
    page_size: 1,
  } as ProductFilters & Params);
  if (!data) return <View style={[styles.budget, styles.placeholder]} />;
  if (data.total === 0) return null;
  const image = assetUrl(data.items[0]?.image_url);
  return (
    <PressScale
      accessibilityRole="link"
      accessibilityLabel={`${label} ${value}`}
      onPress={() => openCollection(`${label} ${value}`, params)}
      style={[styles.budget, dark && { backgroundColor: colors.velvet }]}
    >
      <Eyebrow style={dark && { color: colors.onVelvetMuted }}>{label}</Eyebrow>
      <Text style={[styles.budgetValue, dark && { color: colors.white }]}>{withTenge(value)}</Text>
      <Text style={[styles.budgetCount, dark && { color: colors.champagne }]}>
        {data.total} {plural(data.total, "аромат", "аромата", "ароматов")} →
      </Text>
      {image && (
        <View style={[styles.budgetPic, dark && styles.budgetPicDark]}>
          <Image source={image} style={StyleSheet.absoluteFill} contentFit="contain" />
        </View>
      )}
    </PressScale>
  );
}

/** «Подарок по бюджету»: the catalog up to a price, and the premium shelf. */
export function Budget({ title, subtitle }: Heading = {}) {
  return (
    <Section title={title || "Подарок по бюджету"} hint={subtitle || undefined}>
      <View style={styles.grid2}>
        {BUDGETS.map((b) => (
          <BudgetTile key={b.label + b.amount} {...b} />
        ))}
      </View>
    </Section>
  );
}

/** Advice where people hesitate: the shop answers in WhatsApp, where orders are agreed too. */
export function Consult({ title, subtitle }: Heading = {}) {
  const telegram = CONTACTS.find((c) => c.kind === "telegram");
  return (
    <View style={styles.consult}>
      <Pearl size={56} style={styles.consultPearl} />
      <Eyebrow style={{ color: colors.onVelvetMuted }}>Консультация</Eyebrow>
      <Title style={{ color: colors.white, marginTop: 8, marginRight: 64 }}>
        {title || "Не знаете, что выбрать?"}
      </Title>
      <Txt style={{ color: colors.onVelvetMuted, marginTop: 10, lineHeight: 22 }}>
        {subtitle ||
          "Расскажите, какие ароматы нравятся и для кого подарок, — подберём несколько вариантов и пришлём фото и цены. Бесплатно."}
      </Txt>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 20 }}>
        <PressScale
          accessibilityRole="link"
          onPress={() =>
            void Linking.openURL(whatsappAbout("Здравствуйте! Помогите подобрать аромат"))
          }
          style={[styles.wa]}
        >
          <Ionicons name="logo-whatsapp" size={18} color={colors.velvet} />
          <Text style={[styles.actionText, { color: colors.velvet }]}>Подобрать в WhatsApp</Text>
        </PressScale>
        {telegram && (
          <PressScale
            accessibilityRole="link"
            onPress={() => void Linking.openURL(telegram.href)}
            style={[styles.tg]}
          >
            <Ionicons name="paper-plane-outline" size={17} color={colors.white} />
            <Text style={[styles.actionText, { color: colors.white }]}>Telegram</Text>
          </PressScale>
        )}
      </View>
    </View>
  );
}

/** «Вы смотрели»: the products this phone opened, the latest first, at today's prices. */
export function Recent({ title, subtitle }: Heading = {}) {
  const ids = useRecentlyViewed();
  const { data } = useApi<Page<ProductListItem>>(ids.length ? "/products" : null, {
    id: ids,
    page_size: ids.length || 1,
  });
  if (!data || data.items.length === 0) return null;
  const items = ids
    .map((id) => data.items.find((p) => p.id === id))
    .filter((p): p is ProductListItem => !!p);
  return (
    <Section title={title || "Вы смотрели"} hint={subtitle || undefined}>
      <Rail items={items} />
    </Section>
  );
}

/** The top houses (`is_top`, ticked in «Бренды») in one short line; the biggest when none are. */
export function BrandsLine({ brands, title, subtitle }: { brands: Brand[] } & Heading) {
  const top = brands.filter((b) => b.is_top);
  const shown = (top.length ? top : brands)
    .slice()
    .sort((a, b) => b.product_count - a.product_count)
    .slice(0, 20);
  if (shown.length === 0) return null;
  return (
    <View style={{ marginTop: space.xxl }}>
      <View style={styles.brandsLine}>
        <Title style={{ fontSize: 20, lineHeight: 25, paddingLeft: 16 }}>{title || "Бренды"}</Title>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 8, paddingHorizontal: 10 }}
        >
          {shown.map((b) => (
            <PressScale
              key={b.id}
              accessibilityRole="link"
              accessibilityLabel={b.name}
              onPress={() => openCollection(b.name, { brand_id: b.id })}
              style={styles.brandChip}
            >
              <Text style={styles.brandName}>{b.name}</Text>
            </PressScale>
          ))}
        </ScrollView>
        <PressScale
          accessibilityRole="link"
          hitSlop={8}
          onPress={() => router.push("/brands" as Href)}
          // Room between the line's last chip, cut at the edge, and the link.
          style={{ paddingLeft: 10, paddingRight: 16 }}
        >
          <Txt style={styles.more}>Все</Txt>
        </PressScale>
      </View>
      {!!subtitle && <Muted style={styles.brandsHint}>{subtitle}</Muted>}
    </View>
  );
}

export const TILE_GAP = 8;
/** The width of a card in the home page's sideways rows. */
const RAIL_CARD = 150;

const styles = StyleSheet.create({
  placeholder: { backgroundColor: colors.goldSoft },
  sectionHead: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    marginBottom: 14,
  },
  // «Все»: a small uppercase link, underlined like a printed reference.
  more: {
    ...type.label,
    color: colors.gold,
    textDecorationLine: "underline",
    paddingBottom: 4,
  },
  trust: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  trustIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  // «С чего начнём?»: a velvet panel with white tiles on it.
  start: {
    marginHorizontal: 16,
    marginTop: space.xxl,
    padding: 14,
    paddingTop: 18,
    borderRadius: radius.lg,
  },
  startHead: { flexDirection: "row", alignItems: "flex-end", gap: 12, marginBottom: 14 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: TILE_GAP },
  entry: {
    borderRadius: radius.md,
    backgroundColor: colors.white,
    padding: 10,
    overflow: "hidden",
  },
  entryTitle: { fontFamily: fonts.serif, fontSize: 16, lineHeight: 20, color: colors.ink },
  entryNote: { fontFamily: fonts.sans, fontSize: 11, color: colors.muted, marginTop: 2 },
  entryPic: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: "58%",
    height: "52%",
    mixBlendMode: "multiply",
  },
  band: { marginTop: space.xxl, paddingVertical: 24 },
  // «Тестеры | Распивы»: two small pills on the velvet, the chosen one mother-of-pearl.
  tryoutSwitch: { flexDirection: "row", gap: 8, paddingHorizontal: 16, marginBottom: 14 },
  tryoutPill: {
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.35)",
    borderRadius: radius.pill,
    paddingHorizontal: 14,
    minHeight: 32,
    justifyContent: "center",
  },
  tryoutPillOn: { backgroundColor: colors.champagne, borderColor: colors.champagne },
  tryoutText: { ...type.label, color: colors.onVelvetMuted },
  bandHint: {
    fontFamily: fonts.sans,
    fontSize: 13,
    lineHeight: 18,
    color: colors.onVelvetMuted,
    marginTop: 4,
  },
  grid2: { flexDirection: "row", flexWrap: "wrap", gap: TILE_GAP, paddingHorizontal: 16 },
  budget: {
    width: "48.5%",
    minHeight: 116,
    borderRadius: radius.lg,
    backgroundColor: colors.white,
    padding: 14,
    overflow: "hidden",
  },
  budgetValue: {
    fontFamily: fonts.serif,
    fontSize: 25,
    color: colors.ink,
    lineHeight: 31,
    fontVariant: ["lining-nums"],
  },
  budgetCount: { fontFamily: fonts.sansMedium, fontSize: 12, color: colors.gold, marginTop: 4 },
  budgetPic: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 64,
    height: 64,
    mixBlendMode: "multiply",
  },
  budgetPicDark: {
    mixBlendMode: "normal",
    backgroundColor: colors.white,
    borderTopLeftRadius: radius.lg,
    right: 0,
    bottom: 0,
    width: 56,
    height: 56,
    overflow: "hidden",
  },
  // Advice: cherry with the brand's pearl.
  consult: {
    marginHorizontal: 16,
    marginTop: space.xxl,
    padding: 22,
    borderRadius: radius.lg,
    backgroundColor: colors.velvet,
    overflow: "hidden",
  },
  consultPearl: { position: "absolute", top: 22, right: 22 },
  actionText: { ...type.label, fontSize: 11, letterSpacing: 1.2 },
  wa: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.pearl,
    borderRadius: radius.sm,
    paddingHorizontal: 16,
    minHeight: 46,
  },
  tg: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.5)",
    borderRadius: radius.sm,
    paddingHorizontal: 16,
    minHeight: 46,
  },
  brandsLine: { flexDirection: "row", alignItems: "center" },
  brandsHint: { fontSize: 13, marginTop: 6, paddingHorizontal: 16 },
  brandChip: {
    backgroundColor: colors.white,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  brandName: { fontFamily: fonts.serif, fontSize: 15, color: colors.ink },
});
