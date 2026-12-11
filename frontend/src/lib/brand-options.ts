// The admin products list's «Бренд» filter (components/admin/BrandFilter.tsx); the app's
// mobile/src/lib/brand-options.ts and chip-picker.ts are the same logic.

/** Brands listed before «Ещё N — уточните поиск». */
export const BRANDS_SHOWN = 12;

interface BrandCount {
  id: number;
  name: string;
  /** Products of the brand, hidden ones too (GET /admin/brands). */
  product_count?: number;
}

export interface BrandOption {
  id: number;
  name: string;
  /** «Chanel · 42». */
  label: string;
  count: number;
}

/**
 * Only the brands that have products, each with its count, the most products first (then by
 * name); the `selected` brand is always in, even empty. A server that sends no count keeps the
 * brand, unlabelled.
 */
export function brandChoices(
  brands: BrandCount[],
  { selected = null }: { selected?: number | null } = {},
): BrandOption[] {
  return brands
    .filter((b) => b.product_count === undefined || b.product_count > 0 || b.id === selected)
    .map((b) => ({ id: b.id, name: b.name, count: b.product_count ?? 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "ru"))
    .map((b) => ({ ...b, label: b.count > 0 ? `${b.name} · ${b.count}` : b.name }));
}

/**
 * The brands whose name has the search (case-insensitive, anywhere; never the count), the first
 * `limit`, with the selected one in front when they would hide it. `hidden` is how many matches
 * are left out.
 */
export function brandMatches(
  options: BrandOption[],
  {
    query = "",
    selected = null,
    limit = BRANDS_SHOWN,
  }: { query?: string; selected?: number | null; limit?: number } = {},
): { shown: BrandOption[]; matching: number; hidden: number } {
  const needle = query.trim().toLowerCase();
  const matching = needle ? options.filter((o) => o.name.toLowerCase().includes(needle)) : options;
  const first = matching.slice(0, limit);
  const chosen = selected === null ? undefined : options.find((o) => o.id === selected);
  const shown = chosen && !first.includes(chosen) ? [chosen, ...first] : first;
  return { shown, matching: matching.length, hidden: Math.max(matching.length - limit, 0) };
}
