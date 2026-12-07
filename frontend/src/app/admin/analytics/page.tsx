"use client";

import Link from "next/link";
import { useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Spinner } from "@/components/ui";
import { dayMonth, plural } from "@/lib/format";
import type { Analytics, SearchStat } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const PERIODS = [7, 30, 90] as const;
const PLATFORMS: Record<string, string> = { web: "Сайт", ios: "iPhone", android: "Android" };
/** Where the WhatsApp button was tapped (lib/analytics.ts pageContext; the app's screens). */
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

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="card p-5">
      <div className="text-xs font-semibold tracking-wide text-muted uppercase">{label}</div>
      <div className="mt-2 text-3xl font-bold">{value.toLocaleString("ru-RU")}</div>
      {hint && <div className="mt-1 text-xs text-muted">{hint}</div>}
    </div>
  );
}

function Searches({ title, rows, empty, hint }: { title: string; rows: SearchStat[]; empty: string; hint?: string }) {
  return (
    <section className="card p-5">
      <h2 className="font-serif text-2xl font-semibold">{title}</h2>
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted">{empty}</p>
      ) : (
        <table className="table-base mt-3">
          <thead>
            <tr>
              <th>Запрос</th>
              <th className="text-right">Раз</th>
              <th className="text-right">Людей</th>
              <th className="text-right">Нашлось</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.query}>
                <td>
                  <Link href={`/catalog?q=${encodeURIComponent(s.query)}`} className="hover:underline">
                    {s.query}
                  </Link>
                </td>
                <td className="text-right">{s.searches}</td>
                <td className="text-right">{s.devices}</td>
                <td className="text-right">{s.results}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/**
 * «Аналитика»: what shoppers looked at, searched for and didn't find, on the site and in the
 * app (backend services/analytics.py). Anonymous; staff are left out.
 */
export default function AnalyticsPage() {
  const [days, setDays] = useState<number>(30);
  const { data, error } = useApi<Analytics>("/admin/analytics", { query: { days } });
  const peak = Math.max(1, ...(data?.daily.map((d) => d.devices) ?? [1]));

  return (
    <>
      <AdminHeader
        title="Аналитика"
        actions={
          <div className="flex gap-1" role="group" aria-label="Период">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={days === p}
                onClick={() => setDays(p)}
                className={`btn btn-sm ${days === p ? "btn-primary" : "btn-outline"}`}
              >
                {p} {plural(p, "день", "дня", "дней")}
              </button>
            ))}
          </div>
        }
      />
      {error && <ErrorBox>{error.message}</ErrorBox>}
      {!data && !error && <Spinner />}
      {data && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Tile label="Посетители" value={data.devices} hint="Разные устройства" />
            <Tile label="Визиты" value={data.sessions} hint="Новый после 30 минут тишины" />
            <Tile label="Просмотры товаров" value={data.views} />
            <Tile label="Поиски" value={data.searches} />
            <Tile label="В корзину" value={data.carts} />
            <Tile
              label="WhatsApp"
              value={data.whatsapp_clicks}
              hint={
                data.whatsapp_contexts.length
                  ? data.whatsapp_contexts
                      .slice(0, 3)
                      .map((c) => `${contextName(c.context)} ${c.clicks}`)
                      .join(" · ")
                  : "Нажатия на кнопку WhatsApp"
              }
            />
            <Tile
              label="Заказы с сайта и приложения"
              value={data.orders}
              hint={
                data.orders_by_platform.length
                  ? data.orders_by_platform.map((p) => `${platformName(p.platform)} ${p.orders}`).join(" · ")
                  : undefined
              }
            />
            <Tile
              label="Заказы на 100 визитов"
              value={data.sessions ? Math.round((data.orders / data.sessions) * 1000) / 10 : 0}
              hint="Онлайн-заказы ÷ визиты"
            />
          </div>

          <section className="card p-5">
            <h2 className="font-serif text-2xl font-semibold">Посетители по дням</h2>
            <p className="mt-1 text-sm text-muted">
              {data.platforms.length
                ? `Устройства: ${data.platforms.map((p) => `${PLATFORMS[p.platform] ?? p.platform} ${p.devices}`).join(" · ")}`
                : "Пока никто не заходил"}
            </p>
            {data.devices > 0 && (
              <>
                <div className="mt-4 flex h-32 items-end justify-between gap-0.5" aria-label="Посетители по дням">
                  {data.daily.map((d) => (
                    <div
                      key={d.day}
                      title={`${dayMonth(d.day)}: ${d.devices} посетит., ${d.sessions} визитов, ${d.views} просмотров`}
                      className={`max-w-7 flex-1 rounded-t ${d.devices ? "bg-gold/75" : "bg-line"}`}
                      style={{ height: d.devices ? `${Math.max(8, (d.devices / peak) * 100)}%` : "2px" }}
                    />
                  ))}
                </div>
                <div className="mt-1 flex justify-between text-xs text-muted">
                  <span>{data.daily[0] ? dayMonth(data.daily[0].day) : ""}</span>
                  <span>больше всего: {peak} в день</span>
                  <span>сегодня</span>
                </div>
              </>
            )}
          </section>

          <section className="card overflow-x-auto p-5">
            <h2 className="font-serif text-2xl font-semibold">Откуда приходят на сайт</h2>
            <p className="mt-1 text-sm text-muted">
              Метка utm_source ссылки или сайт, с которого перешли. Заказы — оформленные на сайте.
            </p>
            {data.sources.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Пока нет визитов.</p>
            ) : (
              <table className="table-base mt-3">
                <thead>
                  <tr>
                    <th>Источник</th>
                    <th className="text-right">Визиты</th>
                    <th className="text-right">Заказы</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sources.map((s) => (
                    <tr key={s.source ?? ""}>
                      <td>{s.source ?? <span className="text-muted">Прямые заходы и закладки</span>}</td>
                      <td className="text-right">{s.sessions}</td>
                      <td className="text-right">{s.orders}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card overflow-x-auto p-5">
            <h2 className="font-serif text-2xl font-semibold">Что смотрят</h2>
            {data.top_products.length === 0 ? (
              <p className="mt-3 text-sm text-muted">Пока нет просмотров.</p>
            ) : (
              <table className="table-base mt-3">
                <thead>
                  <tr>
                    <th>Товар</th>
                    <th className="text-right">Просмотры</th>
                    <th className="text-right">Людей</th>
                    <th className="text-right">В корзину</th>
                    <th className="text-right">Заказано, шт.</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top_products.map((p) => (
                    <tr key={p.product_id}>
                      <td>
                        <Link href={`/admin/products/${p.product_id}`} className="hover:underline">
                          <span className="text-muted">{p.brand}</span> {p.name}
                        </Link>
                      </td>
                      <td className="text-right">{p.views}</td>
                      <td className="text-right">{p.devices}</td>
                      <td className="text-right">{p.carts}</td>
                      <td className="text-right">{p.ordered}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <Searches title="Что ищут" rows={data.top_searches} empty="Пока никто не искал." />
            <Searches
              title="Искали, но не нашли"
              rows={data.not_found}
              empty="Всё, что искали, нашлось."
              hint="Нет в каталоге или названо иначе: что закупить или как ещё назвать товар."
            />
          </div>
        </div>
      )}
    </>
  );
}
