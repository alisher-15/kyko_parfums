import type {
  Gender,
  OrderChannel,
  OrderStatus,
  PaymentMethod,
  PriceTier,
  PromotionStatus,
  StockReason,
  TakenVia,
  UserRole,
} from "./types";

export const CURRENCY = process.env.NEXT_PUBLIC_CURRENCY || "₸";

const numberFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

export function money(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${numberFormat.format(value)} ${CURRENCY}`;
}

/** How a variant is named everywhere: "100 мл", "100 мл, тестер", "Чёрная" (same as the backend). */
export function volumeLabel(
  volumeMl: number | null,
  isTester?: boolean,
  option?: string,
  isDecant?: boolean,
): string {
  const parts = volumeMl ? [`${volumeMl} мл`] : [];
  if (option) parts.push(option);
  if (isTester) parts.push("тестер");
  if (isDecant) parts.push("распив");
  return parts.join(", ");
}

/** A product's variants in a card: "50 / 100 мл", else "Чёрная / Бежевая", else "5 вариантов". */
export function variantsLine(p: {
  volumes: number[];
  options?: string[];
  decant?: { sizes: number[] } | null;
}): string {
  if (p.volumes.length) return `${p.volumes.join(" / ")} мл`;
  // Sold only in decants: their sizes («распив 3 / 5 / 10 мл»).
  if (p.decant?.sizes.length && !p.options?.length) return decantsLine(p.decant.sizes);
  const options = p.options ?? [];
  if (options.length > 3) return `${options.length} ${plural(options.length, "вариант", "варианта", "вариантов")}`;
  return options.join(" / ");
}

/** "распив 3 / 5 / 10 мл" */
export function decantsLine(sizes: number[]): string {
  return sizes.length ? `распив ${sizes.join(" / ")} мл` : "распив";
}

/** "Coco Mademoiselle, 100 мл"; the name alone when the variant has no label (a bag). */
export function itemLabel(
  name: string,
  volumeMl: number | null,
  isTester?: boolean,
  option?: string,
  isDecant?: boolean,
): string {
  const label = volumeLabel(volumeMl, isTester, option, isDecant);
  return label ? `${name}, ${label}` : name;
}

/** "30 сентября" for a date such as "2026-09-30" (a calendar date, no time zone shift). */
export function dayMonth(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}

/** "−15%": a discount without trailing zeros. */
export function percentOff(value: number): string {
  return `−${Number(value.toFixed(2))}%`;
}

export const PROMOTION_STATUS_LABELS: Record<PromotionStatus, string> = {
  running: "Идёт",
  scheduled: "Запланирована",
  ended: "Закончилась",
  off: "Выключена",
};

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const GENDER_LABELS: Record<Gender, string> = {
  female: "Женский",
  male: "Мужской",
  unisex: "Унисекс",
};

export const ROLE_LABELS: Record<UserRole, string> = {
  retail: "Розница",
  wholesale: "Опт",
  bulk_wholesale: "Крупный опт",
  admin: "Администратор (владелец)",
  cashier: "Кассир",
  warehouse: "Склад",
};

export const TIER_LABELS: Record<PriceTier, string> = {
  retail: "Розничная цена",
  wholesale: "Оптовая цена",
  bulk: "Цена крупного опта",
};

export const STATUS_LABELS: Record<OrderStatus, string> = {
  new: "Новый",
  processing: "В обработке",
  shipped: "Отправлен",
  delivered: "Доставлен",
  cancelled: "Отменён",
};

export const STATUS_COLORS: Record<OrderStatus, string> = {
  new: "bg-sky-50 text-sky-700 border-sky-200",
  processing: "bg-amber-50 text-amber-700 border-amber-200",
  shipped: "bg-violet-50 text-violet-700 border-violet-200",
  delivered: "bg-emerald-50 text-emerald-700 border-emerald-200",
  cancelled: "bg-stone-100 text-stone-600 border-stone-200",
};

export function splitNotes(notes: string | null): string[] {
  if (!notes) return [];
  return notes
    .split(/[,;\n]/)
    .map((n) => n.trim())
    .filter(Boolean);
}

export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

type VariantLike = { is_decant?: boolean; is_active: boolean; retail_price: number };

/** A decant made by «create-decants» and not filled in yet: hidden and without a price. */
export function isEmptyDecant(v: VariantLike): boolean {
  return !!v.is_decant && !v.is_active && !(v.retail_price > 0);
}

/** «+ 3 распива не заполнены» for the products list: empty decants are not listed one by one. */
export function emptyDecantsNote(variants: VariantLike[]): string {
  const n = variants.filter(isEmptyDecant).length;
  return n ? `+ ${n} ${plural(n, "распив", "распива", "распивов")} не заполнено` : "";
}

export const CHANNEL_LABELS: Record<OrderChannel, string> = {
  online: "Сайт",
  store: "Магазин",
};

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: "Наличные",
  card: "Карта",
  transfer: "Kaspi / перевод",
  other: "Другое",
};

export const TAKEN_VIA_LABELS: Record<TakenVia, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  phone: "Телефон",
  other: "Другое",
};

export const STOCK_REASON_LABELS: Record<StockReason, string> = {
  online_order: "Заказ на сайте",
  store_sale: "Продажа в магазине",
  order_cancel: "Отмена / возврат",
  manual: "Ручная правка",
  import: "Импорт Excel",
  order_edit: "Изменение заказа",
  return: "Возврат покупателя",
  receipt: "Приёмка",
  inventory: "Пересчёт",
};

/** A Kazakhstan phone written in full: +7 and ten digits (8 and ten digits counts too). */
export function isFullPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 11 && (digits[0] === "7" || digits[0] === "8");
}

/**
 * A phone number as it is typed, in the Kazakhstan format: «+7 701 234 56 78». The country
 * code is always +7: a leading 8 («8 701…») or a pasted 11-digit number becomes +7, and «701…»
 * typed without it gets it. Emptied by deleting back past «+7».
 */
export function formatPhone(input: string): string {
  const digits = input.replace(/\D/g, "");
  if (!digits) return "";
  let national: string;
  if (input.trimStart().startsWith("+7")) national = digits.slice(1);
  else if (digits[0] === "8" || (digits[0] === "7" && digits.length === 11)) national = digits.slice(1);
  else national = digits;
  national = national.slice(0, 10);
  // «8» alone: the start of «8 701…», shown as +7; «+7» alone: being deleted.
  if (!national) return digits === "8" ? "+7 " : "";
  const parts = [national.slice(0, 3), national.slice(3, 6), national.slice(6, 8), national.slice(8, 10)];
  return `+7 ${parts.filter(Boolean).join(" ")}`;
}

/** A stock count line off by more than this, or a count off by more than BIG_DIFF_TOTAL in all,
 * is checked once more before it is posted: a slip («4» for «40») would set the stock wrong. */
export const BIG_DIFF_LINE = 5;
export const BIG_DIFF_TOTAL = 10;

/** The lines of a count that differ a lot from the system, and whether the count needs a check. */
export function bigDifferences<L extends { counted: number; expected: number | null }>(
  lines: L[],
): { lines: L[]; needsCheck: boolean } {
  const off = (l: L) => (l.expected === null ? 0 : Math.abs(l.counted - l.expected));
  const big = lines.filter((l) => off(l) > BIG_DIFF_LINE);
  const total = lines.reduce((sum, l) => sum + off(l), 0);
  return { lines: big, needsCheck: big.length > 0 || total > BIG_DIFF_TOTAL };
}
