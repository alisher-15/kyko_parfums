// The admin products list's «Бренд» filter (app/(tabs)/(admin)/admin/products/index.tsx; the
// website's BrandFilter does the same): plain logic with no React Native, so node tests load it.

interface BrandCount {
  id: number;
  name: string;
  /** Products of the brand, hidden ones too (GET /admin/brands). */
  product_count?: number;
}

export interface BrandOption {
  value: string;
  /** «Chanel · 42». */
  label: string;
  /** What the search looks in: the name alone, so «4» doesn't find every brand with 4 products. */
  search: string;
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
    .map((b) => ({ brand: b, count: b.product_count ?? 0 }))
    .sort((a, b) => b.count - a.count || a.brand.name.localeCompare(b.brand.name, "ru"))
    .map(({ brand, count }) => ({
      value: String(brand.id),
      label: count > 0 ? `${brand.name} · ${count}` : brand.name,
      search: brand.name,
      count,
    }));
}
