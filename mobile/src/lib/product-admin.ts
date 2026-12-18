import type { AdminProduct, AdminVariant } from "./admin-types";

// The products list's filters as chips, the owner's cost column and «Создать похожий»: the same as
// the site's products page (frontend/src/app/admin/products/products-admin.tsx). Pure, for tests.

export type ProductsSort =
  "" | "new" | "updated" | "stock_asc" | "stock_desc" | "price_asc" | "price_desc";

export const SORTS: { value: ProductsSort; label: string }[] = [
  { value: "", label: "По бренду и названию" },
  { value: "new", label: "Сначала новые" },
  { value: "updated", label: "Недавно изменённые" },
  { value: "stock_asc", label: "Остаток: меньше" },
  { value: "stock_desc", label: "Остаток: больше" },
  { value: "price_asc", label: "Цена: дешевле" },
  { value: "price_desc", label: "Цена: дороже" },
];

/** Concentrations the type filter offers (the server compares them case-insensitively). */
export const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

export interface ProductFilters {
  brand_id: string;
  /** A section or group with everything in it; "0" = products not placed anywhere. */
  category_id: string;
  is_active: "" | "true" | "false";
  price_check: "" | "below_cost" | "markup_down" | "markup_up";
  /** «in» some left, «few» 1–5 left, «out» none, «minus» owed to customers. */
  stock_state: "" | "in" | "few" | "out" | "minus";
  gender: "" | "female" | "male" | "unisex";
  type: string;
  sort: ProductsSort;
  not_sold: boolean;
  no_cost: boolean;
  no_variants: boolean;
  is_new: boolean;
  no_photo: boolean;
  no_barcode: boolean;
}

export const EMPTY_FILTERS: ProductFilters = {
  brand_id: "",
  category_id: "",
  is_active: "",
  price_check: "",
  stock_state: "",
  gender: "",
  type: "",
  sort: "",
  not_sold: false,
  no_cost: false,
  no_variants: false,
  is_new: false,
  no_photo: false,
  no_barcode: false,
};

// «Нужно заказать» is the «minus» of the stock filter (old links with backordered=true open it).
export type FilterToggle =
  "not_sold" | "no_variants" | "is_new" | "no_photo" | "no_barcode" | "no_cost";

export const TOGGLES: { key: FilterToggle; label: string }[] = [
  { key: "not_sold", label: "Не продаётся на сайте" },
  { key: "no_cost", label: "В наличии без себестоимости" },
  { key: "no_variants", label: "Без цен / объёмов" },
  { key: "is_new", label: "Выбор Kyko" },
  { key: "no_photo", label: "Без фото" },
  { key: "no_barcode", label: "Без штрихкода" },
];

const ACTIVE_LABELS = { true: "На сайте", false: "Скрытые" } as const;
const STOCK_LABELS = {
  in: "В наличии",
  few: "Мало (1–5 шт.)",
  out: "Нет в наличии",
  minus: "Нужно заказать (в минусе)",
} as const;
const CHECK_LABELS = {
  below_cost: "Ниже себестоимости",
  markup_down: "Наценка упала",
  markup_up: "Наценка выросла",
} as const;
const GENDERS = { female: "Женский", male: "Мужской", unisex: "Унисекс" } as const;

export interface FilterChip {
  key: keyof ProductFilters;
  label: string;
}

/**
 * The applied filters, one chip each (× takes it away). The sort is not a filter: it has no chip.
 * `names` gives the brand's and the section's names (the id while they load).
 */
export function filterChips(
  f: ProductFilters,
  names: { brand?: string; section?: string } = {},
): FilterChip[] {
  const chips: FilterChip[] = [];
  if (f.brand_id) chips.push({ key: "brand_id", label: names.brand ?? `Бренд № ${f.brand_id}` });
  if (f.category_id)
    chips.push({
      key: "category_id",
      label: f.category_id === "0" ? "Без раздела" : (names.section ?? `Раздел № ${f.category_id}`),
    });
  if (f.is_active) chips.push({ key: "is_active", label: ACTIVE_LABELS[f.is_active] });
  if (f.stock_state) chips.push({ key: "stock_state", label: STOCK_LABELS[f.stock_state] });
  if (f.price_check) chips.push({ key: "price_check", label: CHECK_LABELS[f.price_check] });
  if (f.gender) chips.push({ key: "gender", label: GENDERS[f.gender] });
  if (f.type) chips.push({ key: "type", label: f.type });
  for (const t of TOGGLES) if (f[t.key]) chips.push({ key: t.key, label: t.label });
  return chips;
}

/** The filters without one of them. */
export function withoutFilter(f: ProductFilters, key: keyof ProductFilters): ProductFilters {
  return { ...f, [key]: EMPTY_FILTERS[key] };
}

/** The list's query: every filter and the sort, as the API takes them. */
export function filtersQuery(f: ProductFilters): Record<string, string | boolean> {
  const { sort, ...rest } = f;
  return { ...rest, ...(sort ? { sort } : {}) };
}

/**
 * The owner's cost of a volume and its retail markup (percent, one decimal), as the site's list
 * shows them; null without a cost.
 */
export function costOf(
  v: Pick<AdminVariant, "cost_price" | "retail_price">,
): { cost: number; markup: number | null } | null {
  if (v.cost_price === null || v.cost_price === undefined) return null;
  const markup =
    v.cost_price > 0 && v.retail_price > 0
      ? Math.round((v.retail_price / v.cost_price - 1) * 1000) / 10
      : null;
  return { cost: v.cost_price, markup };
}

/** What «Создать похожий» copies into a new product: everything but the name and the volumes. */
export function likeFields(p: AdminProduct) {
  return {
    brand_id: p.brand_id,
    category_id: p.category_id,
    type: p.type ?? "",
    gender: p.gender,
    category: p.category ?? "",
    longevity: p.longevity ?? "",
    top_notes: p.top_notes ?? "",
    mid_notes: p.mid_notes ?? "",
    base_notes: p.base_notes ?? "",
    description: p.description ?? "",
  };
}

/** Products a bulk action takes at once (POST /admin/products/bulk refuses more). */
export const MAX_PICK = 500;

/** The ids with `id` added, or null when that would pass MAX_PICK. */
export function pickOne(ids: Set<number>, id: number): Set<number> | null {
  if (ids.has(id)) return ids;
  if (ids.size >= MAX_PICK) return null;
  return new Set([...ids, id]);
}

/** «Выбрать все»: the first MAX_PICK of `ids`, and whether some were left out. */
export function pickAll(ids: number[]): { picked: Set<number>; cut: boolean } {
  return { picked: new Set(ids.slice(0, MAX_PICK)), cut: ids.length > MAX_PICK };
}

export const PICK_LIMIT_TEXT = `Не больше ${MAX_PICK} товаров за раз`;

/** «+60%» / «−20,4%»: the retail markup on the cost, one decimal; null without a cost or price. */
export function markupLabel(cost: number | null | undefined, retail: number): string | null {
  if (cost === null || cost === undefined || !(cost > 0) || !(retail > 0)) return null;
  const m = Math.round((retail / cost - 1) * 1000) / 10;
  return `${m < 0 ? "−" : "+"}${String(Math.abs(m)).replace(".", ",")}%`;
}

export type BulkAction = "show" | "hide" | "category" | "gender" | "is_new";

/**
 * The question before a bulk action, naming what it sets (the section, «Для кого», on or off),
 * the same on the site and in the app. `target` is the section's or the gender's name.
 */
export function bulkQuestion(
  action: BulkAction,
  count: number,
  target?: string | boolean | null,
): string {
  const n = `${count} товар(ов)`;
  switch (action) {
    case "show":
      return `Показать на сайте ${n}?`;
    case "hide":
      return `Скрыть с сайта ${n}?`;
    case "category":
      return `Перенести ${n} в раздел «${target}»?`;
    case "gender":
      return target ? `Поставить «Для кого: ${target}» у ${n}?` : `Убрать «Для кого» у ${n}?`;
    case "is_new":
      return target ? `Добавить ${n} в «Выбор Kyko»?` : `Убрать ${n} из «Выбор Kyko»?`;
  }
}

/**
 * Why a new product's «Первый объём» can't go with it, or null: something typed there (a volume,
 * a barcode, a price) is never dropped silently. `price` is its retail price as read (NaN or null
 * when not a number). The site's form says the same.
 */
export function firstVolumeProblem(
  typed: string[],
  price: number | null,
  volumeMl: string,
  perfume: boolean,
): string | null {
  if (!typed.some((t) => t.trim() !== "")) return null;
  if (!(price !== null && price > 0))
    return "Первый объём: укажите розничную цену больше 0 или очистите его поля";
  if (perfume && !volumeMl.trim()) return "Первый объём: укажите объём в мл";
  return null;
}
