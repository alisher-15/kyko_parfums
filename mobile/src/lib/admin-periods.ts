/**
 * Dates for the admin screens, as on the website (frontend/src/lib/orders-list.ts): the orders
 * list's quick periods counted in the shop's own day, and the month grid of the promotion's date
 * picker. Plain logic, no React Native, so tests/admin-periods.test.mjs runs it in Node.
 */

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

export function isPeriod(value: unknown): value is Period {
  return PERIODS.some((p) => p.key === value);
}

/** Today's date (YYYY-MM-DD) in the shop's time zone; the device's own day if Intl can't. */
export function shopDate(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: SHOP_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const day = `${get("year")}-${get("month")}-${get("day")}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  } catch {
    // no time zone data: the device's day below
  }
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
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

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export const MONTHS = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
];

export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

/** «YYYY-MM» of a date, or of a month moved by `months`. */
export function monthOf(day: string, months = 0): string {
  const [y, m] = day.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + months, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * The weeks of a month («YYYY-MM»), Monday first: each a row of seven dates (YYYY-MM-DD), null
 * where the day falls in the next or previous month.
 */
export function monthGrid(month: string): (string | null)[][] {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${month}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
