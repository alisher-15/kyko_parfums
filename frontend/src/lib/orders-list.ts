"use client";

import { useSyncExternalStore } from "react";

/**
 * The admin orders list keeps its filters, search and page in the URL
 * (/admin/orders?status=new&period=today&page=2), like the products list. The last one shown is
 * remembered for this tab, so an order's «← Все заказы» leads back to the same filtered page.
 */
export const ORDERS_LIST = "/admin/orders";
const KEY = "kyko.admin.orders-list";

/** The shop's time zone, the client's one copy of backend settings.timezone (change both
 * together): «Сегодня» and the dashboard's days are the shop's days. Import it, never repeat it. */
export const SHOP_TIME_ZONE = "Asia/Almaty";

export type Period = "today" | "yesterday" | "7" | "30";

export const PERIODS: { key: Period; label: string }[] = [
  { key: "today", label: "Сегодня" },
  { key: "yesterday", label: "Вчера" },
  { key: "7", label: "7 дней" },
  { key: "30", label: "30 дней" },
];

/** Today's date (YYYY-MM-DD) in the shop's time zone; the device's own day if Intl can't. */
export function shopDate(now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: SHOP_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
  }
}

/** A YYYY-MM-DD date moved by `days`. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The inclusive dates of a quick period, counted back from the shop's today. */
export function periodDates(period: Period, today: string): { date_from: string; date_to: string } {
  if (period === "today") return { date_from: today, date_to: today };
  if (period === "yesterday") {
    const y = addDays(today, -1);
    return { date_from: y, date_to: y };
  }
  return { date_from: addDays(today, 1 - Number(period)), date_to: today };
}

export function isPeriod(value: string | null): value is Period {
  return PERIODS.some((p) => p.key === value);
}

export function rememberOrdersList(href: string): void {
  try {
    window.sessionStorage.setItem(KEY, href);
  } catch {
    // storage unavailable: the link leads to the whole list
  }
}

function read(): string {
  try {
    const href = window.sessionStorage.getItem(KEY);
    // Only the list page itself: the value goes into a link.
    return href && /^\/admin\/orders(\?[^#]*)?$/.test(href) ? href : ORDERS_LIST;
  } catch {
    return ORDERS_LIST;
  }
}

const subscribe = () => () => {};

/** Where «← Все заказы» leads: the list as it was last shown, or the whole list. */
export function useOrdersListHref(): string {
  return useSyncExternalStore(subscribe, read, () => ORDERS_LIST);
}
