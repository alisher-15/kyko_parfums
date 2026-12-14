// What a catalog list is called and which address stands for it. The page's <h1> (catalog-view.tsx,
// in the browser) and its <title>, description and canonical URL (catalog/page.tsx, on the server)
// read the same rules, so a section's tab says «Парфюмерия», not «Все товары».
import { plural } from "@/lib/format";
import { promotionTitle } from "@/lib/promotion-title";

/** Names the address alone doesn't give: looked up by id (the tree, the brand, the promotion). */
export interface CatalogNames {
  section?: string;
  brand?: string;
  promotion?: string | null;
}

/** The «Для кого» tiles' words (home-sections.tsx `FIXED_TILES`). */
const GENDERS: Record<string, string> = { female: "Для неё", male: "Для него", unisex: "Унисекс" };

/** The collections of «Подборки», in the order a list is named by them. */
const COLLECTIONS: [key: string, title: string][] = [
  ["on_sale", "Акции"],
  ["is_new", "Выбор Kyko"],
  ["tester", "Тестеры"],
  ["decant", "Распивы"],
  ["top", "Ниша и люкс"],
];

/** A parameter given once (a filter ticked twice names no single brand). */
function single(params: URLSearchParams, key: string): string | undefined {
  const values = params.getAll(key);
  return values.length === 1 && values[0] ? values[0] : undefined;
}

/**
 * What names the list, first match wins: a search, a promotion, a section, a collection, a brand,
 * «Для кого». `keys` are the parameters that make that list, the rest are filters on top of it.
 */
export function catalogSubject(params: URLSearchParams): { kind: string; keys: [string, string][] } {
  const q = params.get("q")?.trim();
  if (q) return { kind: "search", keys: [["q", q]] };
  for (const key of ["promotion_id", "category_id"]) {
    const value = single(params, key);
    if (value) return { kind: key, keys: [[key, value]] };
  }
  // A collection before a brand: «Распивы» with a brand ticked is still «Распивы».
  for (const [key] of COLLECTIONS) {
    if (params.get(key) === "true") return { kind: key, keys: [[key, "true"]] };
  }
  const brand = single(params, "brand_id");
  if (brand) return { kind: "brand_id", keys: [["brand_id", brand]] };
  const gender = single(params, "gender");
  if (gender && GENDERS[gender]) return { kind: "gender", keys: [["gender", gender]] };
  return { kind: "all", keys: [] };
}

/** The list's heading: «Парфюмерия», «Chanel», «Тестеры», «Акция», «Каталог». */
export function catalogHeading(params: URLSearchParams, names: CatalogNames): string {
  const { kind, keys } = catalogSubject(params);
  const value = keys[0]?.[1] ?? "";
  switch (kind) {
    case "search":
      return `«${value}»`;
    case "promotion_id":
      return promotionTitle(names.promotion);
    case "category_id":
      return names.section ?? "Каталог";
    case "brand_id":
      return names.brand ?? "Каталог";
    case "gender":
      return GENDERS[value];
    case "all":
      return "Каталог";
    default:
      return COLLECTIONS.find(([key]) => key === kind)?.[1] ?? "Каталог";
  }
}

/**
 * The canonical address of a list: the list itself without the filters on top of it (a section
 * with a brand ticked is the section). Its page number stays only on the unfiltered list, since
 * page 2 of a filtered list is another set of products.
 */
export function catalogCanonical(params: URLSearchParams): string {
  const { keys } = catalogSubject(params);
  const canonical = new URLSearchParams(keys);
  const page = Number(params.get("page"));
  const others = [...params.keys()].filter((k) => k !== "page" && !keys.some(([key]) => key === k));
  if (Number.isInteger(page) && page > 1 && others.length === 0) canonical.set("page", String(page));
  const qs = canonical.toString();
  return qs ? `/catalog?${qs}` : "/catalog";
}

/** «Парфюмерия в Kyko: 412 товаров…»: a list's description for search results. */
export function catalogDescription(heading: string, count?: number): string {
  const many = count ? `: ${count} ${plural(count, "товар", "товара", "товаров")}` : "";
  return `${heading} в Kyko${many}. Оригинальная парфюмерия и косметика в розницу и оптом.`;
}
