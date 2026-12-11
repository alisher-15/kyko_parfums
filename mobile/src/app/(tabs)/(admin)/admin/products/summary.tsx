import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { AdminScreen, Block, KV, Pill } from "@/components/admin/kit";
import { CameraScanner, normalizeScan, type ScanResult } from "@/components/admin/scan";
import { ProductImage } from "@/components/product";
import { Button, EmptyState, ErrorState, Loader, Muted, Notice, Title, Txt } from "@/components/ui";
import type { AdminProduct, AdminVariant, VariantSupplierPrice } from "@/lib/admin-types";
import { errorText } from "@/lib/api";
import { tenge, volumeLabel } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { findScanned, markupOf, markupText, otherVariants } from "@/lib/scan-summary";
import { colors, fonts, radius } from "@/theme";

/**
 * What a barcode scanned in «Товары» opens: the one volume that carries it at a glance (cost,
 * the three prices with their markups, stock, the suppliers' prices, SKU and barcodes), the
 * product's other volumes and decants, and the way into the full card. «Сканировать ещё» reads
 * the next code here. The site's /admin/products/summary is the same.
 */
export default function ScanSummaryScreen() {
  const params = useLocalSearchParams<{ product: string; variant: string }>();
  return (
    <AdminScreen title="Сводка по товару" area={null}>
      {Number(params.product) > 0 ? (
        <Summary productId={Number(params.product)} variantId={Number(params.variant)} />
      ) : (
        // Opened without a product (a bad link): never a request for /admin/products/NaN.
        <EmptyState
          icon="cube-outline"
          title="Товар не найден"
          action={<Button title="К товарам" onPress={() => router.navigate("/admin/products")} />}
        />
      )}
    </AdminScreen>
  );
}

function Summary({ productId, variantId }: { productId: number; variantId: number }) {
  const product = useApi<AdminProduct>(`/admin/products/${productId}`);
  const prices = useApi<VariantSupplierPrice[]>(`/admin/products/${productId}/supplier-prices`);
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState<ScanResult | null>(null);

  /** The next code: its volume's summary replaces this one; anything else as in «Товары». */
  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    try {
      const hit = await findScanned(code);
      if (hit.kind === "none") {
        return { ok: false, title: "Товар не найден", detail: `Штрихкод ${code}` };
      }
      if (hit.kind === "many") {
        return {
          ok: false,
          title: `Штрихкод есть у нескольких товаров: ${hit.total}`,
          detail: "Они найдутся в «Товарах» по этому коду",
          action: {
            label: "Показать их",
            run: () => router.navigate({ pathname: "/admin/products", params: { q: code } }),
          },
        };
      }
      setScanning(false);
      if (hit.kind === "variant") {
        router.setParams({ product: String(hit.productId), variant: String(hit.variantId) });
      } else {
        router.replace({ pathname: "/admin/products/[id]", params: { id: hit.productId } });
      }
      return { ok: true, title: hit.title };
    } catch (e) {
      return { ok: false, title: errorText(e) };
    }
  };

  const camera = (
    <CameraScanner
      visible={scanning}
      title="Сводка по товару"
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
  );

  if (product.error && !product.data) {
    return <ErrorState message={product.error.message} onRetry={() => void product.refetch()} />;
  }
  if (!product.data) return <Loader />;
  const p = product.data;
  const v = p.variants.find((x) => x.id === variantId);
  const others = v ? otherVariants(p, v) : [];
  const supplierPrices = (prices.data ?? []).filter((x) => x.variant_id === variantId);

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={product.isRefetching}
            onRefresh={() => {
              void product.refetch();
              void prices.refetch();
            }}
            tintColor={colors.gold}
          />
        }
      >
        <View style={styles.head}>
          <ProductImage
            uri={v?.photo_url ?? p.image_url}
            seed={p.id}
            style={styles.photo}
            iconSize={28}
          />
          <View style={{ flex: 1, gap: 4 }}>
            <Muted style={{ fontSize: 13 }}>{p.brand.name}</Muted>
            <Title style={{ fontSize: 22 }} testID="summary-title">
              {p.name}
              {p.type ? ` · ${p.type}` : ""}
            </Title>
            {v && (
              <Txt style={styles.volume} testID="summary-volume">
                {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant) || "Без объёма"}
              </Txt>
            )}
            <View style={styles.pills}>
              {v && !v.is_active && <Pill tone="muted" label="Объём скрыт" />}
              {!p.is_active && <Pill tone="muted" label="Товар скрыт" />}
              {v && v.stock < 0 && <Pill tone="warn" label="Под заказ" />}
            </View>
          </View>
        </View>

        {!v ? (
          <Notice tone="error">Этого объёма у товара больше нет.</Notice>
        ) : (
          <>
            <Block title="Цены">
              <KV
                label="Себестоимость"
                value={tenge(v.cost_price)}
                strong
                color={v.cost_price === null ? colors.warn : undefined}
              />
              <PriceLine label="Розница" price={v.retail_price} cost={v.cost_price} />
              <PriceLine label="Опт" price={v.wholesale_price} cost={v.cost_price} />
              <PriceLine label="Крупный опт" price={v.bulk_price} cost={v.cost_price} />
              {v.cost_price === null && (
                <Muted style={{ fontSize: 13 }}>
                  Себестоимости нет: она придёт с прайсом поставщика или приёмкой.
                </Muted>
              )}
            </Block>

            <Block title="Наличие">
              <KV
                label="Остаток"
                value={v.stock < 0 ? `${v.stock} шт. (должны покупателям)` : `${v.stock} шт.`}
                strong
                color={v.stock < 0 ? colors.warn : v.stock === 0 ? colors.danger : undefined}
              />
              <KV
                label="На сайте"
                value={v.is_active && p.is_active && v.retail_price > 0 ? "Да" : "Нет"}
              />
            </Block>

            {supplierPrices.length > 0 && (
              <Block title="Поставщики">
                {supplierPrices.map((s) => (
                  <KV
                    key={s.supplier_id}
                    label={s.is_main ? `${s.supplier} (основной)` : s.supplier}
                    value={`${tenge(s.price)}${s.latest ? "" : " (нет в последнем прайсе)"}`}
                  />
                ))}
              </Block>
            )}

            <Block title="Коды">
              <KV label="Артикул" value={v.sku || "—"} />
              <KV label="Штрихкод" value={v.barcodes.length ? v.barcodes.join(", ") : "—"} />
            </Block>

            {others.length > 0 && (
              <Block title="Другие объёмы">
                {others.map((o) => (
                  <OtherVariant key={o.id} variant={o} productId={p.id} />
                ))}
              </Block>
            )}
          </>
        )}

        <Button
          title="Открыть карточку"
          icon="create-outline"
          testID="summary-open"
          onPress={() => router.push({ pathname: "/admin/products/[id]", params: { id: p.id } })}
        />
        <Button
          kind="outline"
          title="Сканировать ещё"
          icon="scan-outline"
          testID="summary-scan"
          onPress={() => {
            setScanned(null);
            setScanning(true);
          }}
        />
      </ScrollView>
      {camera}
    </View>
  );
}

function PriceLine({
  label,
  price,
  cost,
}: {
  label: string;
  price: number | null;
  cost: number | null;
}) {
  const markup = markupOf(price, cost);
  const below = markup !== null && markup < 0;
  return (
    <KV
      label={label}
      value={
        price === null || !(price > 0)
          ? "—"
          : `${tenge(price)}${markup !== null ? `  ${markupText(markup)}` : ""}`
      }
      strong
      color={below ? colors.danger : undefined}
    />
  );
}

/** Another volume of the product: tap to see its summary. */
function OtherVariant({ variant: o, productId }: { variant: AdminVariant; productId: number }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.setParams({ product: String(productId), variant: String(o.id) })}
      style={({ pressed }) => [styles.other, pressed && { backgroundColor: colors.cream }]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
          {volumeLabel(o.volume_ml, o.is_tester, o.option, o.is_decant) || "Без объёма"}
          {!o.is_active ? " · скрыт" : ""}
        </Txt>
        <Muted style={{ fontSize: 12 }}>
          {tenge(o.retail_price)}
          {o.wholesale_price !== null ? ` · опт ${tenge(o.wholesale_price)}` : ""}
          {o.cost_price !== null ? ` · себест. ${tenge(o.cost_price)}` : ""}
        </Muted>
      </View>
      <Txt style={{ fontSize: 13, color: o.stock < 0 ? colors.warn : colors.ink }}>
        {o.stock} шт.
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", gap: 14, alignItems: "flex-start" },
  photo: { width: 96, height: 96, borderRadius: radius.md },
  volume: { fontFamily: fonts.sansBold, fontSize: 18 },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  other: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
});
