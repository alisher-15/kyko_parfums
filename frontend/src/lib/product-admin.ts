// The products list's bulk choice and its questions, and the owner's markup label: the same as
// the app's mobile/src/lib/product-admin.ts. Pure.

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
