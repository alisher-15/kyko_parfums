import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import {
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProductImage, QuantityStepper } from "@/components/product";
import { ProductGallery } from "@/components/product-gallery";
import { CartButton } from "@/components/shop";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Eyebrow,
  IconButton,
  Loader,
  Muted,
  PressScale,
  Title,
  Txt,
} from "@/components/ui";
import { ApiError } from "@/lib/api";
import { haptic } from "@/lib/motion";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { siteUrl } from "@/lib/config";
import { whatsappAbout } from "@/lib/contacts";
import { useCurrency } from "@/lib/currency";
import { useFavorites } from "@/lib/favorites";
import { gallerySlides } from "@/lib/gallery";
import {
  GENDER_LABELS,
  TIER_LABELS,
  dayMonth,
  percentOff,
  splitNotes,
  tenge,
  volumeLabel,
} from "@/lib/format";
import { useApi } from "@/lib/queries";
import { rememberViewed } from "@/lib/recent";
import { track } from "@/lib/analytics";
import { hasTitleText } from "@/lib/promotion-title";
import { useShopping } from "@/lib/shopping";
import type { Deal, PricingRules, ProductDetail, VariantPublic } from "@/lib/types";
import { colors, fonts, radius, type } from "@/theme";

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = Number(id);
  const valid = Number.isInteger(productId) && productId > 0;
  const product = useApi<ProductDetail>(valid ? `/products/${productId}` : null);
  // For «Вы смотрели» on the home screen: only a product the shop could show.
  const shownId = product.data?.id;
  useEffect(() => {
    if (shownId) {
      rememberViewed(shownId);
      track({ kind: "view", product_id: shownId });
    }
  }, [shownId]);
  const rules = useApi<PricingRules>("/pricing/rules");
  const favorites = useFavorites();
  const shopping = useShopping();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const header = (
    <Stack.Screen
      options={{
        title: "",
        // Once the product is here, its studio stage runs up under a transparent header.
        headerTransparent: !!product.data,
        headerRight: () =>
          valid ? (
            <View style={{ flexDirection: "row" }}>
              <IconButton
                name="share-outline"
                label="Поделиться"
                onPress={() => {
                  const p = product.data;
                  const url = siteUrl(`/products/${productId}`);
                  void Share.share(
                    Platform.OS === "ios"
                      ? { url, message: p ? `${p.brand.name} ${p.name}` : undefined }
                      : { message: p ? `${p.brand.name} ${p.name} — ${url}` : url },
                  );
                }}
              />
              {/* The staff have no favorites and no cart in the app (lib/shopping.ts). */}
              {shopping && (
                <IconButton
                  testID="product-favorite"
                  name={favorites.has(productId) ? "heart" : "heart-outline"}
                  color={favorites.has(productId) ? colors.gold : colors.ink}
                  label={favorites.has(productId) ? "Убрать из избранного" : "В избранное"}
                  onPress={() => {
                    haptic.tap();
                    favorites.toggle(productId);
                  }}
                />
              )}
              {shopping && <CartButton />}
            </View>
          ) : null,
      }}
    />
  );

  if (!valid || (product.error instanceof ApiError && product.error.status === 404)) {
    return (
      <>
        {header}
        <EmptyState
          icon="water-outline"
          title="Товар не найден"
          text="Возможно, его убрали из каталога."
          action={<Button title="В каталог" onPress={() => router.navigate("/catalog")} />}
        />
      </>
    );
  }
  if (product.error && !product.data) {
    return (
      <>
        {header}
        <ErrorState message={product.error.message} onRetry={() => void product.refetch()} />
      </>
    );
  }
  if (!product.data) {
    return (
      <>
        {header}
        <Loader />
      </>
    );
  }

  const p = product.data;
  const variant = p.variants.find((v) => v.id === selectedId) ?? mainVariant(p.variants);

  return (
    <>
      {header}
      <ProductBody product={p} variant={variant} rules={rules.data} onSelect={setSelectedId} />
    </>
  );
}

/**
 * The variant chosen when the screen opens: the bottle most people buy, 100 ml when there is one,
 * else the largest bottle, so nobody adds a 10 ml miniature by accident; with no bottle, a tester
 * by the same rule; with only decants, the cheapest decant (ties: the smaller), so the screen
 * opens on «Распив» at the price the card's «от …» showed. The website's product page picks the
 * same.
 */
function mainVariant(variants: VariantPublic[]): VariantPublic | undefined {
  // Bottles come first, testers after them (the API orders them so).
  const bottles = variants.filter((v) => !v.is_tester && !v.is_decant);
  const testers = variants.filter((v) => v.is_tester);
  const kind = bottles.length ? bottles : testers;
  if (kind.length)
    return (
      kind.find((v) => v.volume_ml === 100) ??
      kind.reduce((best, v) => ((v.volume_ml ?? 0) > (best.volume_ml ?? 0) ? v : best))
    );
  // Only decants: the cheapest at the viewer's price, the smaller of two at the same price, so
  // the page says what the card's «от …» says.
  return variants
    .filter((v) => v.is_decant)
    .reduce<VariantPublic | undefined>(
      (best, v) =>
        !best ||
        v.price < best.price ||
        (v.price === best.price && (v.volume_ml ?? 0) < (best.volume_ml ?? 0))
          ? v
          : best,
      undefined,
    );
}

/**
 * A perfume is spoken of as a scent in a bottle («Флакон», «об аромате»); make-up and bags as a
 * product («Товар», «о товаре»). A shop too old to send the section's kind sells perfume.
 */
function isPerfume(product: ProductDetail): boolean {
  return (product.kind ?? "perfume") === "perfume";
}

function ProductBody({
  product,
  variant,
  rules,
  onSelect,
}: {
  product: ProductDetail;
  variant: VariantPublic | undefined;
  rules: PricingRules | undefined;
  onSelect: (id: number) => void;
}) {
  const { width, height } = useWindowDimensions();
  // The stage: the studio backdrop runs up under the header (which is opaque in the stack's
  // options and would hide the bottle's top), the bottle stands in what is left below it, and the
  // sheet slides over the foot. The visible part is kept low (about a third of the screen) so
  // that the kind switch and the volumes are above the «В корзину» bar on a 6.1–6.3" iPhone
  // without scrolling; a small phone (SE) gets the minimum.
  const headerHeight = useSafeAreaInsets().top + 44;
  // A short screen (SE) gets a lower stage, or the volumes would not fit above the bar.
  const visibleHeight = Math.min(
    320,
    Math.max(170, Math.round(height * (height < 700 ? 0.27 : 0.33))),
  );
  const photoHeight = headerHeight + visibleHeight;
  const gallery = variant ? gallerySlides(product, variant) : null;
  const { user } = useAuth();
  const shopping = useShopping();
  const { add, count } = useCart();
  const { money } = useCurrency();
  const [qty, setQty] = useState(1);
  const perfume = isPerfume(product);

  const choose = (v: VariantPublic) => {
    onSelect(v.id);
    setQty(1);
  };

  const addToCart = () => {
    if (!variant) return;
    add(
      {
        variantId: variant.id,
        productId: product.id,
        productName: product.name,
        brandName: product.brand.name,
        volumeMl: variant.volume_ml,
        option: variant.option,
        isTester: variant.is_tester,
        isDecant: variant.is_decant,
        imageUrl: variant.photo_url ?? product.image_url,
      },
      qty,
    );
    setQty(1);
    if (Platform.OS !== "web")
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    // «Вы выбрали»: the sheet with the quantity and the way to the checkout (app/added.tsx).
    router.push({
      pathname: "/added",
      params: { product: String(product.id), variant: String(variant.id) },
    });
  };

  const chips = [
    product.type,
    product.gender && GENDER_LABELS[product.gender],
    product.category,
    product.longevity && `Стойкость: ${product.longevity}`,
  ].filter(Boolean) as string[];

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        {gallery ? (
          // With decants shown: one photo per size, then the bottle (lib/gallery.ts).
          <ProductGallery
            slides={gallery.slides}
            index={gallery.index}
            seed={product.id}
            width={width}
            height={photoHeight}
            topInset={headerHeight}
          />
        ) : (
          <ProductImage
            uri={variant?.photo_url ?? product.image_url}
            seed={product.id}
            style={[styles.photo, { height: photoHeight }]}
            iconSize={56}
            topInset={headerHeight}
            studio
          />
        )}
        <View style={styles.content}>
          {(product.category_path ?? []).length > 0 && (
            // The product's section and group, as the website's breadcrumbs.
            <View style={styles.path} accessibilityLabel="Разделы">
              {(product.category_path ?? []).map((c, i) => (
                <PressScale
                  key={c.id}
                  accessibilityRole="link"
                  hitSlop={6}
                  onPress={() =>
                    router.push({
                      pathname: "/collection",
                      params: { category_id: c.id, title: c.name },
                    })
                  }
                  style={{ flexDirection: "row" }}
                >
                  {i > 0 && <Muted style={styles.pathText}> › </Muted>}
                  <Muted style={[styles.pathText, { textDecorationLine: "underline" }]}>
                    {c.name}
                  </Muted>
                </PressScale>
              ))}
            </View>
          )}
          <PressScale
            accessibilityRole="link"
            onPress={() =>
              router.push({
                pathname: "/collection",
                params: { brand_id: product.brand.id, title: product.brand.name },
              })
            }
          >
            <Eyebrow style={{ fontSize: 12 }}>{product.brand.name}</Eyebrow>
          </PressScale>
          <Title style={styles.name} accessibilityRole="header">
            {product.name}
          </Title>
          {chips.length > 0 && <Muted style={styles.facts}>{chips.join("  ·  ")}</Muted>}

          {!variant ? (
            <Card style={{ marginTop: 20 }}>
              <Muted>Цена и наличие уточняются. Напишите менеджеру или загляните позже.</Muted>
            </Card>
          ) : (
            <Purchase product={product} variant={variant} rules={rules} onSelect={choose} />
          )}

          {variant?.next_tier_price != null && (
            <View style={styles.teaser}>
              <Eyebrow>Ваша следующая цена</Eyebrow>
              <View
                style={{ flexDirection: "row", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}
              >
                <Txt style={{ fontFamily: fonts.sansBold, fontSize: 22 }}>
                  {money(variant.next_tier_price)}
                </Txt>
                <Muted style={{ fontSize: 13 }}>
                  на крупном опте · −
                  {Math.round((1 - variant.next_tier_price / variant.price) * 100)}% к вашей цене
                </Muted>
              </View>
              <Muted style={{ fontSize: 13 }}>
                {rules?.next_tier_terms || "Условия перехода на крупный опт уточнит менеджер."}
              </Muted>
              <Button
                small
                kind="gold"
                title="Запросить крупный опт"
                style={{ alignSelf: "flex-start", marginTop: 6 }}
                onPress={() => router.push("/wholesale")}
              />
            </View>
          )}

          <PressScale
            accessibilityRole="link"
            onPress={() => {
              track({ kind: "whatsapp_click", context: "product" });
              void Linking.openURL(
                whatsappAbout(
                  `Здравствуйте! Вопрос про ${product.brand.name} ${product.name}${variant ? `, ${volumeLabel(variant.volume_ml, variant.is_tester, variant.option, variant.is_decant)}` : ""}: ${siteUrl(`/products/${product.id}`)}`,
                ),
              );
            }}
            style={styles.ask}
          >
            <Ionicons name="logo-whatsapp" size={20} color="#1fa855" />
            <Txt style={{ flex: 1, fontFamily: fonts.sansMedium }}>
              {perfume ? "Спросить об аромате в WhatsApp" : "Спросить о товаре в WhatsApp"}
            </Txt>
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          </PressScale>

          <NotesPyramid product={product} />

          {product.description && (
            <View style={{ marginTop: 24, gap: 6 }}>
              <Txt style={styles.label}>Описание</Txt>
              <Txt style={{ color: "#44403c", lineHeight: 23 }}>{product.description}</Txt>
            </View>
          )}

          {(!user || user.role === "retail") && (
            <PressScale
              accessibilityRole="link"
              onPress={() =>
                router.push(
                  user ? "/wholesale" : { pathname: "/register", params: { next: "/wholesale" } },
                )
              }
              style={styles.wholesale}
            >
              <View style={{ flex: 1, gap: 4 }}>
                <Txt style={{ fontFamily: fonts.serif, fontSize: 19, lineHeight: 24 }}>
                  Для магазинов и салонов
                </Txt>
                <Muted style={{ fontSize: 13, lineHeight: 19 }}>
                  Оптовые цены для бизнеса — после заявки и подтверждения менеджером.
                </Muted>
                <Txt style={styles.link}>
                  {user ? "Оставить заявку" : "Зарегистрироваться и оставить заявку"}
                </Txt>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </PressScale>
          )}
        </View>
      </ScrollView>

      {/* «В корзину»: for those who shop (the staff sell at the till). */}
      {variant && shopping && (
        <View style={styles.bar}>
          <View style={{ flexDirection: "row", gap: 10, alignItems: "center" }}>
            <QuantityStepper value={qty} onChange={setQty} />
            <Button
              testID="add-to-cart"
              // With the cart's bag next to it, a narrow phone has no room for the sum.
              title={
                count > 0 && width < 400 ? "В корзину" : `В корзину · ${money(variant.price * qty)}`
              }
              style={{ flex: 1 }}
              onPress={addToCart}
            />
            {/* Once something is in the cart, the way to it is right here. */}
            {count > 0 && <CartButton boxed />}
          </View>
        </View>
      )}
    </View>
  );
}

function Purchase({
  product,
  variant,
  rules,
  onSelect,
}: {
  product: ProductDetail;
  variant: VariantPublic;
  rules: PricingRules | undefined;
  onSelect: (v: VariantPublic) => void;
}) {
  const { money } = useCurrency();
  const discounted = variant.price < variant.retail_price;
  const bottles = product.variants.filter((v) => !v.is_tester && !v.is_decant);
  const testers = product.variants.filter((v) => v.is_tester);
  // Decants (a few ml poured apart) are in the card only while the shop shows them.
  const decants = product.variants.filter((v) => v.is_decant);
  const volumes = variant.is_decant ? decants : variant.is_tester ? testers : bottles;
  // Switching between the bottle and the tester keeps the volume when there is one.
  const target = (kind: VariantPublic[]) =>
    kind.find((v) => v.id === variant.id) ??
    kind.find(
      (v) => v.volume_ml === variant.volume_ml && (v.option ?? "") === (variant.option ?? ""),
    ) ??
    kind.find((v) => v.volume_ml === variant.volume_ml) ??
    kind[0];
  // Perfumes are chosen by volume; bags and shades by their option («Чёрная», «02»). A product
  // with one unnamed variant (a bag) has nothing to choose.
  const byVolume = volumes.every((v) => v.volume_ml !== null && !v.option);
  const showChoice =
    volumes.length > 1 || volumes.some((v) => volumeLabel(v.volume_ml, false, v.option));

  return (
    <View style={{ marginTop: 10, gap: 10 }}>
      {testers.length + decants.length > 0 && (
        <View style={{ gap: 8 }}>
          <View style={styles.kinds} accessibilityRole="radiogroup">
            {bottles.length > 0 && (
              <KindButton
                title={isPerfume(product) ? "Флакон" : "Товар"}
                active={!variant.is_tester && !variant.is_decant}
                onPress={() => onSelect(target(bottles))}
              />
            )}
            {testers.length > 0 && (
              <KindButton
                title="Тестер"
                active={variant.is_tester}
                onPress={() => onSelect(target(testers))}
              />
            )}
            {decants.length > 0 && (
              <KindButton
                title="Распив"
                active={Boolean(variant.is_decant)}
                onPress={() => onSelect(target(decants))}
              />
            )}
          </View>
        </View>
      )}

      <View style={{ gap: 6, display: showChoice ? "flex" : "none" }}>
        <Txt style={styles.label}>{byVolume ? "Объём" : "Вариант"}</Txt>
        <View style={styles.volumes}>
          {volumes.map((v) => {
            const on = v.id === variant.id;
            return (
              <PressScale
                key={v.id}
                testID={`volume-${v.id}`}
                accessibilityRole="radio"
                aria-checked={on}
                onPress={() => {
                  if (!on) haptic.select();
                  onSelect(v);
                }}
                style={[styles.volume, on && styles.volumeOn]}
              >
                <Txt style={styles.volumeMl}>
                  {volumeLabel(v.volume_ml, false, v.option) || "Стандарт"}
                </Txt>
                <Txt style={styles.volumePrice}>{money(v.price)}</Txt>
              </PressScale>
            );
          })}
        </View>
      </View>

      {/* What a tester / a decant is: under the volumes, so they stay in sight on a small screen. */}
      {(variant.is_tester || variant.is_decant) && (
        <View style={{ gap: 6 }}>
          {variant.is_tester && (
            <Muted style={{ fontSize: 13 }}>
              Тестер — тот же аромат, что и в обычном флаконе, но в простой упаковке.
            </Muted>
          )}
          {variant.is_decant && (
            <Muted style={{ fontSize: 13 }}>
              Распив — тот же аромат, разлитый из оригинального флакона в маленький флакон.
            </Muted>
          )}
        </View>
      )}

      <View style={styles.priceBlock}>
        <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
          <Txt style={styles.price} testID="product-price">
            {money(variant.price)}
          </Txt>
          {discounted && <Txt style={styles.oldPrice}>{money(variant.retail_price)}</Txt>}
        </View>
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          {variant.deal ? (
            <Badge label={`Акция ${percentOff(variant.deal.discount_percent)}`} />
          ) : (
            variant.price_tier !== "retail" && <Eyebrow>{TIER_LABELS[variant.price_tier]}</Eyebrow>
          )}
          {variant.is_tester && <Eyebrow>· Тестер</Eyebrow>}
          {variant.is_decant && <Eyebrow>· Распив</Eyebrow>}
        </View>
        {variant.deal && dealLine(variant.deal) !== "" && (
          <Muted style={{ fontSize: 13 }}>{dealLine(variant.deal)}</Muted>
        )}

        {(variant.wholesale_price !== null || variant.bulk_price !== null) && (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <PriceCell label="Розница" value={variant.retail_price} />
            {variant.wholesale_price !== null && (
              <PriceCell
                label="Опт"
                value={variant.wholesale_price}
                hint={thresholdHint(rules, "wholesale")}
              />
            )}
            {variant.bulk_price !== null && (
              <PriceCell
                label="Крупный опт"
                value={variant.bulk_price}
                hint={thresholdHint(rules, "bulk")}
              />
            )}
          </View>
        )}

        {discounted && !variant.deal && rules && hasThresholds(rules) && (
          <Muted style={{ fontSize: 12 }}>
            {rules.mode === "order_total"
              ? "Сниженная цена применяется, когда сумма заказа достигает порога. Иначе заказ считается по рознице."
              : "Сниженная цена применяется к позиции, когда её количество достигает порога."}
          </Muted>
        )}

        {(variant.stock !== null || variant.sku) && (
          <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
            {variant.stock !== null && (
              <Txt style={{ color: colors.warn, fontSize: 14 }}>
                Осталось мало: {variant.stock} шт.
              </Txt>
            )}
            {variant.sku && <Muted style={{ fontSize: 12 }}>Артикул: {variant.sku}</Muted>}
          </View>
        )}
      </View>
    </View>
  );
}

/** «Весна» — до 31 декабря; a title with nothing to read («.» of a finished banner) is left out.
 *  The site's product page says the same. */
function dealLine(deal: Deal): string {
  const ends = deal.ends_on ? `до ${dayMonth(deal.ends_on)}` : "";
  if (!hasTitleText(deal.title)) return ends && `Действует ${ends}`;
  return [`«${deal.title.trim()}»`, ends].filter(Boolean).join(" — ");
}

function KindButton({
  title,
  active,
  onPress,
}: {
  title: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <PressScale
      accessibilityRole="radio"
      aria-checked={active}
      onPress={() => {
        if (!active) haptic.select();
        onPress();
      }}
      style={[styles.kind, active && styles.kindOn]}
    >
      <Txt style={[styles.kindText, active && { color: colors.ink }]}>{title}</Txt>
    </PressScale>
  );
}

function PriceCell({ label, value, hint }: { label: string; value: number; hint?: string | null }) {
  const { money } = useCurrency();
  return (
    <View style={styles.cell}>
      <Muted style={{ fontSize: 11 }}>{label}</Muted>
      <Txt
        style={{ fontFamily: fonts.sansSemi, fontSize: 13 }}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {money(value)}
      </Txt>
      {hint && <Muted style={{ fontSize: 11, textAlign: "center" }}>{hint}</Muted>}
    </View>
  );
}

function thresholdHint(rules: PricingRules | undefined, tier: "wholesale" | "bulk"): string | null {
  if (!rules) return null;
  if (rules.mode === "order_total") {
    const amount =
      tier === "wholesale" ? rules.wholesale_min_order_amount : rules.bulk_min_order_amount;
    return amount ? `от ${tenge(amount)} в заказе` : null;
  }
  const qty = tier === "wholesale" ? rules.wholesale_min_item_qty : rules.bulk_min_item_qty;
  return qty && qty > 1 ? `от ${qty} шт.` : null;
}

function hasThresholds(rules: PricingRules): boolean {
  return rules.mode === "order_total"
    ? !!(rules.wholesale_min_order_amount || rules.bulk_min_order_amount)
    : (rules.wholesale_min_item_qty ?? 1) > 1 || (rules.bulk_min_item_qty ?? 1) > 1;
}

/**
 * The notes as pearls on a thread («Каждая — жемчужина»): the top notes are the smallest
 * pearl, gone first; the base the largest, staying longest.
 */
function NotesPyramid({ product }: { product: ProductDetail }) {
  const levels = [
    { title: "Верхние ноты", when: "первые 15 минут", notes: splitNotes(product.top_notes) },
    { title: "Ноты сердца", when: "следующие 2–4 часа", notes: splitNotes(product.mid_notes) },
    { title: "Базовые ноты", when: "до конца дня", notes: splitNotes(product.base_notes) },
  ]
    .map((l, depth) => ({ ...l, depth }))
    .filter((l) => l.notes.length > 0);
  if (levels.length === 0) return null;
  return (
    <View style={{ marginTop: 24, gap: 14 }}>
      <Txt style={styles.label}>Пирамида аромата</Txt>
      <View>
        <View style={styles.blotter} />
        {levels.map((l) => (
          <View key={l.title} style={styles.level}>
            <View style={styles.spotCell}>
              <View style={[styles.spot, SPOTS[l.depth]]}>
                <View style={styles.shine} />
              </View>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{l.title}</Txt>
              <Muted style={{ fontSize: 12 }}>{l.when}</Muted>
              <View style={[styles.chips, { marginTop: 6 }]}>
                {l.notes.map((n) => (
                  <Chip key={n} label={n} />
                ))}
              </View>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

/** A pearl per level: it grows from the top notes to the base. */
const SPOTS = [
  { width: 12, height: 12, borderRadius: 6 },
  { width: 18, height: 18, borderRadius: 9 },
  { width: 24, height: 24, borderRadius: 12 },
];

const styles = StyleSheet.create({
  photo: { width: "100%" },
  // The sheet: rounded at the top, over the stage's foot.
  content: {
    marginTop: -24,
    paddingHorizontal: 20,
    paddingTop: 18,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    backgroundColor: colors.cream,
  },
  name: { ...type.display, fontSize: 28, lineHeight: 35, marginTop: 2 },
  facts: { fontSize: 13, marginTop: 4 },
  link: {
    fontFamily: fonts.sansSemi,
    fontSize: 13,
    color: colors.gold,
    textDecorationLine: "underline",
    marginTop: 4,
  },
  priceBlock: {
    gap: 10,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  path: { flexDirection: "row", flexWrap: "wrap", marginBottom: 2 },
  pathText: { fontSize: 12 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 },
  blotter: {
    position: "absolute",
    left: 13,
    top: 10,
    bottom: 10,
    width: 2,
    borderRadius: 1,
    backgroundColor: "#dcbdb1",
  },
  level: { flexDirection: "row", gap: 12, paddingVertical: 8 },
  spotCell: { width: 28, alignItems: "center", paddingTop: 2 },
  // A pearl: mother-of-pearl with a darker rim and a white shine at the top left.
  spot: {
    backgroundColor: "#ecd9cf",
    borderWidth: 1,
    borderColor: "#dcbdb1",
    overflow: "hidden",
  },
  shine: {
    position: "absolute",
    top: "14%",
    left: "18%",
    width: "42%",
    height: "42%",
    borderRadius: 99,
    backgroundColor: colors.white,
    opacity: 0.9,
  },
  label: {
    fontFamily: fonts.sansBold,
    fontSize: 11,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    color: colors.muted,
  },
  // «Флакон | Тестер | Распив» as words with an underline, like a printed tab.
  kinds: { flexDirection: "row", alignSelf: "flex-start", gap: 20 },
  kind: {
    paddingVertical: 4,
    borderBottomWidth: 1.5,
    borderBottomColor: "transparent",
  },
  kindOn: { borderBottomColor: colors.ink },
  kindText: { ...type.label, fontSize: 12, color: colors.muted },
  volumes: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // A volume: a white tile with a hairline; the chosen one has an ink frame.
  volume: {
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    borderRadius: radius.sm,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minWidth: 96,
    gap: 1,
  },
  volumeOn: { borderColor: colors.ink, borderWidth: 1.5 },
  volumeMl: { fontFamily: fonts.sansSemi, fontSize: 15 },
  volumePrice: { fontSize: 12, color: colors.muted },
  price: { fontFamily: fonts.sansSemi, fontSize: 28, lineHeight: 34 },
  oldPrice: { fontSize: 17, color: colors.muted, textDecorationLine: "line-through" },
  cell: {
    flex: 1,
    backgroundColor: colors.white,
    borderRadius: radius.sm,
    padding: 8,
    alignItems: "center",
    gap: 2,
  },
  teaser: {
    marginTop: 20,
    backgroundColor: colors.goldSoft,
    borderRadius: radius.lg,
    padding: 16,
    gap: 4,
  },
  // Rows between hairlines: wholesale and the question in WhatsApp.
  wholesale: {
    marginTop: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  ask: {
    marginTop: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  bar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.cream,
    paddingHorizontal: 16,
    paddingTop: 12,
    // The tab bar is right under it (iOS: the screen ends above the floating bar).
    paddingBottom: 10,
    gap: 8,
  },
  added: { flexDirection: "row", alignItems: "center", gap: 6, justifyContent: "center" },
});
