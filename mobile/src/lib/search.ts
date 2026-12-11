import { useEffect, useState } from "react";
import { trackSearch } from "./analytics";
import { useApi } from "./queries";
import { prefs } from "./storage";
import type { Brand, ProductPage } from "./types";

/**
 * Live search, as on the website (frontend/src/lib/search.ts): the search screen shows «Вы
 * искали» and the top brands before typing, and the brands and products it finds while typing.
 */

const HISTORY_KEY = "kyko.searches";
const HISTORY_SIZE = 8;
export const MIN_LETTERS = 2;
const PAUSE_MS = 300;
export const SUGGESTED = 6;

export function searchHistory(): Promise<string[]> {
  return prefs.get<string[]>(HISTORY_KEY, []);
}

export function clearSearchHistory(): Promise<void> {
  return prefs.set(HISTORY_KEY, []);
}

/**
 * The shopper settled on a query: a suggestion tapped, «Найти» / «Показать все», or a pause on
 * the results. It goes to «Вы искали» and, once, to the shop's statistics.
 */
export async function commitSearch(query: string, results: number | null): Promise<void> {
  const q = query.trim();
  if (!q) return;
  const history = await searchHistory();
  await prefs.set(
    HISTORY_KEY,
    [q, ...history.filter((h) => h.toLowerCase() !== q.toLowerCase())].slice(0, HISTORY_SIZE),
  );
  if (results !== null) trackSearch(q, results);
}

export interface Suggestions {
  query: string | null;
  brands: Brand[];
  products: ProductPage | undefined;
  /** Products found (0 when only similar ones came back), null while loading. */
  found: number | null;
  loading: boolean;
  /** The search didn't answer (no connection): the screen says so and offers a retry. */
  error: string | null;
  retry: () => void;
}

export function useSuggestions(text: string): Suggestions {
  const [query, setQuery] = useState<string | null>(null);
  useEffect(() => {
    const q = text.trim();
    const t = setTimeout(() => setQuery(q.length >= MIN_LETTERS ? q : null), PAUSE_MS);
    return () => clearTimeout(t);
  }, [text]);
  const brands = useApi<Brand[]>(query ? "/brands" : null, { q: query ?? "" });
  const products = useApi<ProductPage>(query ? "/products" : null, {
    q: query ?? "",
    page_size: SUGGESTED,
  });
  const fresh = !!query && !products.isPlaceholderData && !!products.data;
  return {
    query,
    brands: query && brands.data ? brands.data.slice(0, 4) : [],
    products: fresh ? products.data : undefined,
    found: fresh && products.data ? (products.data.similar ? 0 : products.data.total) : null,
    loading: !!query && (products.isFetching || brands.isFetching),
    error: query && products.error && !fresh ? products.error.message : null,
    retry: () => {
      void products.refetch();
      void brands.refetch();
    },
  };
}

/** Commit a search once the shopper has looked at its results for a moment. */
export function useCommitOnPause(s: Suggestions): void {
  useEffect(() => {
    if (!s.query || s.found === null) return;
    const q = s.query;
    const found = s.found;
    const t = setTimeout(() => void commitSearch(q, found), 1500);
    return () => clearTimeout(t);
  }, [s.query, s.found]);
}
