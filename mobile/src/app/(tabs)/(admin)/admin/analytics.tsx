import { router } from "expo-router";
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { AdminScreen, Block, KV } from "@/components/admin/kit";
import { Button, Chip, ErrorState, Loader, Muted, Txt } from "@/components/ui";
import type { Analytics, SalesProduct, SalesReport, SearchStat } from "@/lib/admin-types";
import { PAYMENT_LABELS, dayMonth, plural, tenge } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

const PERIODS = [7, 30, 90] as const;
const PLATFORMS: Record<string, string> = { web: "Сайт", ios: "iPhone", android: "Android" };
/** Where the WhatsApp button was tapped: the site's pages and the app's screens. */
const CONTEXTS: Record<string, string> = {
  home: "Главная",
  product: "Товар",
  catalog: "Каталог",
  categories: "Разделы",
  brands: "Бренды",
  cart: "Корзина",
  search: "Поиск",
  collection: "Подборка",
  contacts: "Контакты",
  favorites: "Избранное",
};

const platformName = (p: string | null) => (p ? (PLATFORMS[p] ?? p) : "Не указано");
const contextName = (c: string | null) => (c ? (CONTEXTS[c] ?? c) : "Не указано");

/**
 * «Аналитика», as on the website: what shoppers looked at, searched for and didn't find, on the
 * site and in the app (backend services/analytics.py). Anonymous; staff are left out.
 */
export default function AnalyticsScreen() {
  return (
    <AdminScreen title="Аналитика" area={null}>
      <Report />
    </AdminScreen>
  );
}

function Report() {
  const [days, setDays] = useState<number>(30);
  const report = useApi<Analytics>("/admin/analytics", { days }, { keepPrevious: true });
  // Another period keeps the figures on screen until its own arrive (no jump back to the top).
  const sales = useApi<SalesReport>("/admin/analytics/sales", { days }, { keepPrevious: true });
  const d = report.data;

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 14 }}
      refreshControl={
        <RefreshControl
          refreshing={report.isRefetching}
          onRefresh={() => void Promise.all([report.refetch(), sales.refetch()])}
          tintColor={colors.gold}
        />
      }
    >
      <View style={{ flexDirection: "row", gap: 8 }} accessibilityLabel="Период">
        {PERIODS.map((p) => (
          <Chip
            key={p}
            label={`${p} ${plural(p, "день", "дня", "дней")}`}
            active={days === p}
            onPress={() => setDays(p)}
          />
        ))}
      </View>

      {sales.error && !sales.data && (
        <Muted style={{ color: colors.danger }}>Продажи: {sales.error.message}</Muted>
      )}
      {sales.data && <Sales report={sales.data} />}

      {report.error && !d ? (
        <ErrorState message={report.error.message} onRetry={() => void report.refetch()} />
      ) : !d ? (
        <Loader />
      ) : (
        <>
          <View style={styles.grid}>
            <Tile label="Посетители" value={d.devices} hint="Разные устройства" />
            <Tile label="Визиты" value={d.sessions} hint="Новый после 30 минут тишины" />
            <Tile label="Просмотры товаров" value={d.views} />
            <Tile label="Поиски" value={d.searches} />
            <Tile label="В корзину" value={d.carts} />
            <Tile
              label="WhatsApp"
              value={d.whatsapp_clicks}
              hint={
                d.whatsapp_contexts.length
                  ? d.whatsapp_contexts
                      .slice(0, 3)
                      .map((c) => `${contextName(c.context)} ${c.clicks}`)
                      .join(" · ")
                  : "Нажатия на кнопку WhatsApp"
              }
            />
            <Tile
              label="Заказы с сайта и приложения"
              value={d.orders}
              hint={
                d.orders_by_platform.length
                  ? d.orders_by_platform
                      .map((p) => `${platformName(p.platform)} ${p.orders}`)
                      .join(" · ")
                  : undefined
              }
            />
            <Tile
              label="Заказы на 100 визитов"
              value={d.sessions ? Math.round((d.orders / d.sessions) * 1000) / 10 : 0}
              hint="Онлайн-заказы ÷ визиты"
            />
          </View>

          <Block title="Посетители по дням">
            <Muted style={{ fontSize: 13 }}>
              {d.platforms.length
                ? "Устройства: " +
                  d.platforms
                    .map((p) => `${PLATFORMS[p.platform] ?? p.platform}: ${p.devices}`)
                    .join(" · ")
                : "Пока никто не заходил"}
            </Muted>
            {d.devices > 0 && <Bars daily={d.daily} />}
          </Block>

          <Block title="Откуда приходят на сайт">
            <Muted style={{ fontSize: 13 }}>
              Метка utm_source ссылки или сайт, с которого перешли. Заказы — оформленные на сайте.
            </Muted>
            {d.sources.length === 0 ? (
              <Muted>Пока нет визитов.</Muted>
            ) : (
              d.sources.map((s) => (
                <KV
                  key={s.source ?? ""}
                  label={s.source ?? "Прямые заходы и закладки"}
                  value={`${s.sessions} виз. · заказов ${s.orders}`}
                />
              ))
            )}
          </Block>

          <Block title="Что смотрят">
            {d.top_products.length === 0 ? (
              <Muted>Пока нет просмотров.</Muted>
            ) : (
              d.top_products.map((p) => (
                <Pressable
                  key={p.product_id}
                  accessibilityRole="link"
                  onPress={() =>
                    router.push({ pathname: "/admin/products/[id]", params: { id: p.product_id } })
                  }
                  style={styles.row}
                >
                  <Txt numberOfLines={2} style={{ fontFamily: fonts.sansSemi }}>
                    <Txt style={{ color: colors.muted }}>{p.brand}</Txt> {p.name}
                  </Txt>
                  <Muted style={{ fontSize: 12 }}>
                    {p.views} просм. · {p.devices} чел. · в корзину {p.carts} · заказано {p.ordered}{" "}
                    шт.
                  </Muted>
                </Pressable>
              ))
            )}
          </Block>

          <Searches title="Что ищут" rows={d.top_searches} empty="Пока никто не искал." />
          <Searches
            title="Искали, но не нашли"
            rows={d.not_found}
            empty="Всё, что искали, нашлось."
            hint="Нет в каталоге или названо иначе: что закупить или как ещё назвать товар. Нажмите запрос — он откроется в товарах."
            missing
          />
        </>
      )}
    </ScrollView>
  );
}

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <View style={styles.tile}>
      <Muted style={styles.tileLabel}>{label}</Muted>
      <Txt style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>
        {value.toLocaleString("ru-RU")}
      </Txt>
      {hint && <Muted style={{ fontSize: 11 }}>{hint}</Muted>}
    </View>
  );
}

/** Visitors per day over the whole period: a quiet day is a thin line, not a gap. */
function Bars({ daily }: { daily: Analytics["daily"] }) {
  const peak = Math.max(1, ...daily.map((d) => d.devices));
  const first = daily[0];
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.bars} accessibilityLabel="Посетители по дням">
        {daily.map((d) => (
          <View
            key={d.day}
            style={[
              styles.bar,
              d.devices ? { height: `${Math.max(8, (d.devices / peak) * 100)}%` } : styles.barEmpty,
            ]}
          />
        ))}
      </View>
      <View style={styles.barLabels}>
        <Muted style={{ fontSize: 11 }}>{first ? dayMonth(first.day) : ""}</Muted>
        <Muted style={{ fontSize: 11 }}>больше всего: {peak} в день</Muted>
        <Muted style={{ fontSize: 11 }}>сегодня</Muted>
      </View>
    </View>
  );
}

/** `missing`: a row opens the admin's product search, «Завести товар» a new product so named. */
function Searches({
  title,
  rows,
  empty,
  hint,
  missing = false,
}: {
  title: string;
  rows: SearchStat[];
  empty: string;
  hint?: string;
  missing?: boolean;
}) {
  return (
    <Block title={title}>
      {hint && <Muted style={{ fontSize: 13 }}>{hint}</Muted>}
      {rows.length === 0 ? (
        <Muted>{empty}</Muted>
      ) : (
        rows.map((s) =>
          missing ? (
            <View key={s.query} style={styles.missing}>
              <Pressable
                accessibilityRole="link"
                accessibilityHint="Найти среди товаров"
                onPress={() => router.push({ pathname: "/admin/products", params: { q: s.query } })}
                style={{ flex: 1, gap: 2 }}
              >
                <Txt style={{ fontFamily: fonts.sansSemi }}>{s.query}</Txt>
                <Muted style={{ fontSize: 12 }}>
                  {s.searches} раз · {s.devices} чел. · нашлось {s.results}
                </Muted>
              </Pressable>
              <Button
                small
                kind="outline"
                title="Завести товар"
                accessibilityLabel={`Завести товар ${s.query}`}
                onPress={() =>
                  router.push({
                    pathname: "/admin/products/[id]",
                    params: { id: "new", name: s.query },
                  })
                }
              />
            </View>
          ) : (
            <KV
              key={s.query}
              label={s.query}
              value={`${s.searches} раз · ${s.devices} чел. · нашлось ${s.results}`}
            />
          ),
        )
      )}
    </Block>
  );
}

const CHANNELS: Record<"site" | "app" | "store", string> = {
  site: "Сайт",
  app: "Приложение",
  store: "Магазин",
};

/**
 * «Продажи», as on the website: orders placed in the period, not cancelled, net of returns (GET
 * /admin/analytics/sales). The margin counts only the units whose cost is known.
 */
function Sales({ report: r }: { report: SalesReport }) {
  const margin = r.costed_revenue
    ? Math.round((r.gross_profit / r.costed_revenue) * 1000) / 10
    : null;
  return (
    <>
      <Txt style={styles.section}>Продажи</Txt>
      <Muted style={{ fontSize: 13 }}>
        Все заказы и продажи в магазине за период, кроме отменённых, за вычетом возвратов, — и
        выданные, и ещё не выданные. Поэтому выручка здесь больше, чем в «Обзоре», где считаются
        только выданные заказы.
      </Muted>
      <View style={styles.grid}>
        <MoneyTile label="Выручка · все заказы" value={tenge(r.revenue)} />
        <MoneyTile label="Заказов" value={r.orders.toLocaleString("ru-RU")} />
        <MoneyTile label="Средний чек" value={tenge(r.average_check)} />
        <MoneyTile
          label="Валовая прибыль"
          value={tenge(r.gross_profit)}
          hint={margin === null ? "Себестоимость не указана" : `Маржа ${margin}%`}
        />
      </View>
      <SalesProducts title="Топ-20 по выручке" rows={r.top_by_revenue} />
      <SalesProducts title="Топ-20 по прибыли" rows={r.top_by_profit} />
      <Block title="Бренды">
        {r.by_brand.length === 0 ? (
          <Muted>Продаж нет.</Muted>
        ) : (
          r.by_brand.map((b) => (
            <KV key={b.brand} label={`${b.brand} · ${b.units} шт.`} value={tenge(b.revenue)} />
          ))
        )}
      </Block>
      <Block title="Оплата и каналы">
        {r.by_payment.map((p) => (
          <KV
            key={p.method ?? "none"}
            label={`${p.method ? PAYMENT_LABELS[p.method] : "Не указано"} · ${p.orders} зак.`}
            value={tenge(p.revenue)}
          />
        ))}
        {r.by_channel.map((c) => (
          <KV
            key={c.channel}
            label={`${CHANNELS[c.channel]} · ${c.orders} зак.`}
            value={tenge(c.revenue)}
          />
        ))}
        {r.by_payment.length === 0 && r.by_channel.length === 0 && <Muted>Продаж нет.</Muted>}
      </Block>
    </>
  );
}

function MoneyTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <View style={styles.tile}>
      <Muted style={styles.tileLabel}>{label}</Muted>
      <Txt style={styles.tileValue} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Txt>
      {hint && <Muted style={{ fontSize: 11 }}>{hint}</Muted>}
    </View>
  );
}

function SalesProducts({ title, rows }: { title: string; rows: SalesProduct[] }) {
  return (
    <Block title={title}>
      {rows.length === 0 ? (
        <Muted>Продаж нет.</Muted>
      ) : (
        rows.map((p, i) => (
          <Pressable
            key={`${p.product_id ?? p.name}-${i}`}
            accessibilityRole={p.product_id ? "link" : undefined}
            disabled={!p.product_id}
            onPress={() =>
              p.product_id &&
              router.push({ pathname: "/admin/products/[id]", params: { id: p.product_id } })
            }
            style={styles.row}
          >
            <Txt numberOfLines={2} style={{ fontFamily: fonts.sansSemi }}>
              <Txt style={{ color: colors.muted }}>{p.brand}</Txt> {p.name}
            </Txt>
            <Muted style={{ fontSize: 12 }}>
              {p.units} шт. · {tenge(p.revenue)}
              {p.gross_profit === null ? "" : ` · прибыль ${tenge(p.gross_profit)}`}
            </Muted>
          </Pressable>
        ))
      )}
    </Block>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: {
    flexBasis: "47%",
    flexGrow: 1,
    backgroundColor: colors.white,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 14,
    gap: 4,
  },
  tileLabel: { fontSize: 11, textTransform: "uppercase", letterSpacing: 0.6 },
  tileValue: { fontFamily: fonts.sansBold, fontSize: 24, lineHeight: 32, color: colors.ink },
  bars: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 2,
    height: 90,
  },
  bar: {
    flex: 1,
    maxWidth: 28,
    backgroundColor: colors.gold,
    opacity: 0.75,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  barEmpty: { height: 2, backgroundColor: colors.line, opacity: 1 },
  barLabels: { flexDirection: "row", justifyContent: "space-between" },
  row: { gap: 2, paddingVertical: 4 },
  section: { fontFamily: fonts.serif, fontSize: 24, color: colors.ink },
  missing: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 4 },
});
