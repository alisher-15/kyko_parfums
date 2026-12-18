import type { ReactNode } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Block, KV, Pill } from "@/components/admin/kit";
import { ProductImage } from "@/components/product";
import { Muted, Notice, Title, Txt } from "@/components/ui";
import { tenge, volumeLabel } from "@/lib/format";
import { markupOf, markupText } from "@/lib/scan-summary";
import { onSale, type SummaryData, type SummaryVolume } from "@/lib/summary-model";
import { colors, fonts, radius } from "@/theme";

/**
 * The summary of a scanned volume at a glance: the three prices, stock, SKU and barcodes, the
 * product's other volumes and decants; for the owner also the cost with the markups and the
 * suppliers' prices (`data.owner`). «Товары» opens it (admin/products/summary.tsx), and so does
 * the staff's «Скан» tab ((scan)/scan.tsx). The buttons under it are the screen's (`children`).
 */
export function ProductSummary({
  data,
  onPickVolume,
  refreshing = false,
  onRefresh,
  bottomInset = 0,
  children,
}: {
  data: SummaryData;
  /** Another volume tapped: its summary in place of this one. */
  onPickVolume: (variantId: number) => void;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Room left free under the list (a tab's own first screen, under the floating tab bar). */
  bottomInset?: number;
  children?: ReactNode;
}) {
  const v = data.volume;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 + bottomInset }}
      refreshControl={
        onRefresh ? (
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} />
        ) : undefined
      }
    >
      <View style={styles.head}>
        <ProductImage
          uri={v?.photo_url ?? data.imageUrl}
          seed={data.productId}
          style={styles.photo}
          iconSize={28}
        />
        <View style={{ flex: 1, gap: 4 }}>
          <Muted style={{ fontSize: 13 }}>{data.brand}</Muted>
          <Title style={{ fontSize: 20, lineHeight: 25 }} testID="summary-title">
            {data.name}
            {data.type ? ` · ${data.type}` : ""}
          </Title>
          {v && (
            <Txt style={styles.volume} testID="summary-volume">
              {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant) || "Без объёма"}
            </Txt>
          )}
          <View style={styles.pills}>
            {v && !v.is_active && <Pill tone="muted" label="Объём скрыт" />}
            {!data.productActive && <Pill tone="muted" label="Товар скрыт" />}
            {v && v.stock < 0 && <Pill tone="warn" label="Под заказ" />}
          </View>
        </View>
      </View>

      {!v ? (
        <Notice tone="error">Этого объёма у товара больше нет.</Notice>
      ) : (
        <>
          <Block title="Цены">
            {data.owner && (
              <KV
                label="Себестоимость"
                value={tenge(v.cost_price)}
                strong
                color={v.cost_price === null ? colors.warn : undefined}
              />
            )}
            <PriceLine
              label="Розница"
              price={v.retail_price}
              cost={data.owner ? v.cost_price : null}
            />
            <PriceLine
              label="Опт"
              price={v.wholesale_price}
              cost={data.owner ? v.cost_price : null}
            />
            <PriceLine
              label="Крупный опт"
              price={v.bulk_price}
              cost={data.owner ? v.cost_price : null}
            />
            {data.owner && v.cost_price === null && (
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
            <KV label="На сайте" value={onSale(data, v) ? "Да" : "Нет"} />
          </Block>

          {data.owner && data.supplierPrices.length > 0 && (
            <Block title="Поставщики">
              {data.supplierPrices.map((s) => (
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
            {v.barcodes !== null && (
              <KV label="Штрихкод" value={v.barcodes.length ? v.barcodes.join(", ") : "—"} />
            )}
          </Block>

          {data.others.length > 0 && (
            <Block title="Другие объёмы">
              {data.others.map((o) => (
                <OtherVolume
                  key={o.id}
                  volume={o}
                  owner={data.owner}
                  onPress={() => onPickVolume(o.id)}
                />
              ))}
            </Block>
          )}
        </>
      )}

      {children}
    </ScrollView>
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
function OtherVolume({
  volume: o,
  owner,
  onPress,
}: {
  volume: SummaryVolume;
  owner: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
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
          {owner && o.cost_price !== null ? ` · себест. ${tenge(o.cost_price)}` : ""}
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
