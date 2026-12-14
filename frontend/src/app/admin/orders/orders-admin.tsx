"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Pagination, Spinner, StatusBadge } from "@/components/ui";
import {
  CHANNEL_LABELS,
  PAYMENT_LABELS,
  ROLE_LABELS,
  STATUS_LABELS,
  TAKEN_VIA_LABELS,
  dateTime,
  money,
} from "@/lib/format";
import {
  ORDERS_LIST,
  PERIODS,
  isPeriod,
  periodDates,
  rememberOrdersList,
  shopDate,
} from "@/lib/orders-list";
import type { AdminOrderBrief, OrderChannel, OrderCounts, OrderStatus, Page } from "@/lib/types";
import { useAuth } from "@/lib/auth";
import { may } from "@/lib/staff";
import { useApi } from "@/lib/use-api";

const PAGE_SIZE = 50;

type Filter =
  | "status"
  | "channel"
  | "q"
  | "period"
  | "date_from"
  | "date_to"
  | "has_returns"
  | "user_id"
  | "page";

/**
 * The filters, search and page are the URL's (/admin/orders?status=new&period=today&page=2), so
 * the list comes back as it was after opening an order: by the browser's back button and by the
 * order's «← Все заказы», which leads to the list last shown here. `period` is a quick period
 * counted from the shop's today when the list loads (a saved «Сегодня» stays today); «Период»
 * keeps its own dates.
 */
export function OrdersAdmin() {
  const committed = useSearchParams().toString();
  const [query, setOptimisticQuery] = useOptimistic(committed);
  const params = new URLSearchParams(query);
  const router = useRouter();
  // «Новый заказ» and «Касса» take money: the owner's and the cashiers' (not the warehouse's).
  const till = may(useAuth().user?.role, "till");
  const status = (params.get("status") ?? "") as OrderStatus | "";
  const channel = (params.get("channel") ?? "") as OrderChannel | "";
  const search = params.get("q") ?? "";
  const period = params.get("period") ?? "";
  const withReturns = params.get("has_returns") === "true";
  const userId = params.get("user_id") ?? "";
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  const dates = isPeriod(period)
    ? periodDates(period, shopDate())
    : period === "custom"
      ? { date_from: params.get("date_from") ?? "", date_to: params.get("date_to") ?? "" }
      : { date_from: "", date_to: "" };

  useEffect(() => {
    rememberOrdersList(committed ? `${ORDERS_LIST}?${committed}` : ORDERS_LIST);
  }, [committed]);

  /** Changes the list's URL; any change but the page itself starts from page 1. */
  const setFilters = (changes: Partial<Record<Filter, string | number | boolean>>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value === "" || value === false) next.delete(key);
      else next.set(key, String(value));
    }
    if (next.get("period") !== "custom") {
      next.delete("date_from");
      next.delete("date_to");
    }
    if (!("page" in changes) || next.get("page") === "1") next.delete("page");
    const qs = next.toString();
    startTransition(() => {
      setOptimisticQuery(qs);
      router.replace(qs ? `${ORDERS_LIST}?${qs}` : ORDERS_LIST, { scroll: false });
    });
  };

  const filters = {
    channel,
    q: search,
    date_from: dates.date_from,
    date_to: dates.date_to,
    has_returns: withReturns || undefined,
    user_id: userId,
  };
  const { data, error, loading } = useApi<Page<AdminOrderBrief>>("/admin/orders", {
    query: { ...filters, status, page, page_size: PAGE_SIZE },
  });
  const counts = useApi<OrderCounts>("/admin/orders/counts", { query: filters });
  const buyer = userId && data?.items[0]?.user_id === Number(userId) ? data.items[0] : null;

  return (
    <>
      <AdminHeader
        title={`Заказы${data ? ` · ${data.total}` : ""}`}
        actions={
          till && (
            <>
              <Link href="/admin/orders/new" className="btn btn-gold btn-sm">
                Новый заказ
              </Link>
              <Link href="/admin/pos" className="btn btn-primary btn-sm">
                Касса
              </Link>
            </>
          )
        }
      />
      {userId && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          <span className="chip border-gold text-gold">
            Заказы покупателя
            {buyer ? ` · ${buyer.user_email ?? buyer.contact_name ?? ""}` : ` № ${userId}`}
          </span>
          <button
            type="button"
            className="text-xs text-muted underline hover:text-ink"
            onClick={() => setFilters({ user_id: "" })}
          >
            Все покупатели
          </button>
        </div>
      )}
      <div className="mb-2 flex flex-wrap gap-2">
        {(["", "online", "store"] as (OrderChannel | "")[]).map((c) => (
          <button
            key={c || "all"}
            onClick={() => setFilters({ channel: c })}
            className={`btn btn-sm ${channel === c ? "btn-gold" : "btn-outline"}`}
          >
            {c ? CHANNEL_LABELS[c] : "Все каналы"}
          </button>
        ))}
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-2" aria-label="Дата заказа">
        <button
          onClick={() => setFilters({ period: "" })}
          className={`btn btn-sm ${period === "" ? "btn-gold" : "btn-outline"}`}
        >
          За всё время
        </button>
        {PERIODS.map((p) => (
          <button
            key={p.key}
            onClick={() => setFilters({ period: p.key })}
            className={`btn btn-sm ${period === p.key ? "btn-gold" : "btn-outline"}`}
          >
            {p.label}
          </button>
        ))}
        <button
          onClick={() => {
            const today = shopDate();
            setFilters({
              period: "custom",
              date_from: dates.date_from || today,
              date_to: dates.date_to || today,
            });
          }}
          className={`btn btn-sm ${period === "custom" ? "btn-gold" : "btn-outline"}`}
        >
          Период
        </button>
        {period === "custom" && (
          <span className="flex items-center gap-1 text-sm">
            с
            <input
              type="date"
              className="input w-auto py-1"
              aria-label="С даты"
              value={dates.date_from}
              max={dates.date_to || undefined}
              onChange={(e) => setFilters({ period: "custom", date_from: e.target.value, date_to: dates.date_to })}
            />
            по
            <input
              type="date"
              className="input w-auto py-1"
              aria-label="По дату"
              value={dates.date_to}
              min={dates.date_from || undefined}
              onChange={(e) => setFilters({ period: "custom", date_from: dates.date_from, date_to: e.target.value })}
            />
          </span>
        )}
        <label className="ml-1 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={withReturns}
            onChange={(e) => setFilters({ has_returns: e.target.checked })}
          />
          С возвратами
        </label>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        {(["", ...Object.keys(STATUS_LABELS)] as (OrderStatus | "")[]).map((s) => {
          const n = counts.data ? (s ? counts.data.by_status[s] : counts.data.total) : null;
          return (
            <button
              key={s || "all"}
              onClick={() => setFilters({ status: s })}
              className={`btn btn-sm ${status === s ? "btn-primary" : "btn-outline"}`}
            >
              {s ? STATUS_LABELS[s] : "Все"}
              {n !== null && <span className="ml-1 tabular-nums opacity-70">{n}</span>}
            </button>
          );
        })}
        <SearchForm key={search} search={search} onSearch={(q) => setFilters({ q })} />
      </div>
      {error && <ErrorBox>{error.message}</ErrorBox>}
      {loading && !data && <Spinner />}
      {data && (
        <div className={loading ? "opacity-60" : ""}>
          {data.items.length === 0 && (
            <div className="card py-8 text-center text-sm text-muted">Заказов нет</div>
          )}
          {/* Phones: tappable cards. */}
          <div className="space-y-3 md:hidden">
            {data.items.map((o) => (
              <Link
                key={o.id}
                href={`/admin/orders/${o.id}`}
                className="card block p-3 active:bg-cream"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">
                    № {o.id} <ChannelTag order={o} />
                  </span>
                  <span className="flex items-center gap-1">
                    <BackorderTag order={o} />
                    <StatusBadge status={o.status} />
                  </span>
                </div>
                <div className="mt-1 text-sm">{o.contact_name ?? "Покупатель без имени"}</div>
                <div className="text-xs text-muted">
                  {[o.contact_phone, ROLE_LABELS[o.customer_role], guest(o)].filter(Boolean).join(" · ")}
                </div>
                <div className="mt-2 flex items-center justify-between text-sm">
                  <span className="text-xs text-muted">
                    {dateTime(o.created_at)} · {o.items_count} шт.
                  </span>
                  <span className="text-right font-semibold">
                    {money(o.total_amount)}
                    {o.returned_amount > 0 && (
                      <span className="block text-xs font-normal text-red-600">
                        возврат −{money(o.returned_amount)}
                      </span>
                    )}
                  </span>
                </div>
              </Link>
            ))}
          </div>

          {/* Desktop: the whole row opens the order. */}
          {data.items.length > 0 && (
            <div className="card hidden overflow-x-auto md:block">
              <table className="table-base">
                <thead>
                  <tr>
                    <th>№</th>
                    <th>Канал</th>
                    <th>Дата</th>
                    <th>Покупатель</th>
                    <th>Тип клиента</th>
                    <th>Товаров</th>
                    <th>Сумма</th>
                    <th>Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((o) => (
                    <tr
                      key={o.id}
                      className="cursor-pointer hover:bg-cream"
                      onClick={() => router.push(`/admin/orders/${o.id}`)}
                    >
                      <td>
                        <Link href={`/admin/orders/${o.id}`} className="font-semibold text-gold">
                          {o.id}
                        </Link>
                      </td>
                      <td>
                        <ChannelTag order={o} />
                      </td>
                      <td className="text-xs">{dateTime(o.created_at)}</td>
                      <td>
                        <div>{o.contact_name ?? <span className="text-muted">—</span>}</div>
                        <div className="text-xs text-muted">
                          {[o.contact_phone, o.user_email ?? guest(o)].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="text-xs">{ROLE_LABELS[o.customer_role]}</td>
                      <td>{o.items_count}</td>
                      <td className="font-semibold">
                        {money(o.total_amount)}
                        {o.returned_amount > 0 && (
                          <div className="text-xs font-normal text-red-600">
                            возврат −{money(o.returned_amount)}
                          </div>
                        )}
                      </td>
                      <td>
                        <StatusBadge status={o.status} />
                        <BackorderTag order={o} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {data && (
        <Pagination
          page={page}
          total={data.total}
          pageSize={PAGE_SIZE}
          onChange={(p) => setFilters({ page: p })}
        />
      )}
    </>
  );
}

function SearchForm({ search, onSearch }: { search: string; onSearch: (q: string) => void }) {
  const [q, setQ] = useState(search);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(q.trim());
      }}
      className="flex w-full gap-2 sm:ml-auto sm:w-auto"
    >
      <input
        className="input"
        type="search"
        aria-label="Поиск заказа"
        placeholder="№, email, имя, телефон"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <button className="btn btn-outline btn-sm">Найти</button>
    </form>
  );
}

/** An order placed on the site without an account: the manager has only the phone. */
function guest(order: AdminOrderBrief): string | null {
  return order.channel === "online" && !order.user_email ? "без регистрации" : null;
}

function ChannelTag({ order }: { order: AdminOrderBrief }) {
  if (order.channel === "online") {
    return (
      <span className="chip">
        {order.taken_via ? TAKEN_VIA_LABELS[order.taken_via] : "Сайт"}
        {order.paid_at && order.payment_method ? ` · ${PAYMENT_LABELS[order.payment_method]}` : ""}
      </span>
    );
  }
  return (
    <span className="chip border-gold text-gold">
      Магазин{order.payment_method ? ` · ${PAYMENT_LABELS[order.payment_method]}` : ""}
    </span>
  );
}

/** Some units were not in stock at checkout and the order has not left the shop yet. */
function BackorderTag({ order }: { order: AdminOrderBrief }) {
  if (!order.has_backorder || !(order.status === "new" || order.status === "processing")) return null;
  return <span className="chip ml-1 bg-amber-100 text-amber-800">под заказ</span>;
}
