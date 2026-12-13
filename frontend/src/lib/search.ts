"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { trackSearch } from "./analytics";
import type { Brand, ProductPage } from "./types";
import { useApi } from "./use-api";

/**
 * Live search, as in Kaspi: the search screen (phones) and the header's dropdown (computers)
 * show suggestions while the shopper types, and «Вы искали» with the top brands before that.
 * The app has the same in mobile/src/lib/search.ts.
 */

const HISTORY_KEY = "kyko.searches";
const HISTORY_SIZE = 8;
/** Suggestions start from this many letters, after a short pause in typing. */
export const MIN_LETTERS = 2;
const PAUSE_MS = 300;
/** How many products a suggestion list shows. */
export const SUGGESTED = 6;

// Who shows «Вы искали» now: told when this tab or another changes it.
const historyListeners = new Set<() => void>();

function rawHistory(): string {
  try {
    return localStorage.getItem(HISTORY_KEY) ?? "";
  } catch {
    return "";
  }
}

function parseHistory(raw: string): string[] {
  try {
    const list: unknown = JSON.parse(raw || "[]");
    return Array.isArray(list) ? list.filter((q): q is string => typeof q === "string") : [];
  } catch {
    return [];
  }
}

function subscribeHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    historyListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** «Вы искали»: this browser's last searches, newest first (none while the page is prerendered). */
export function useSearchHistory(): string[] {
  const raw = useSyncExternalStore(subscribeHistory, rawHistory, () => "");
  return useMemo(() => parseHistory(raw), [raw]);
}

function saveHistory(list: string[]): void {
  try {
    if (list.length) localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    else localStorage.removeItem(HISTORY_KEY);
  } catch {
    // Storage blocked: no history, the search still works.
  }
  historyListeners.forEach((listener) => listener());
}

export function clearSearchHistory(): void {
  saveHistory([]);
}

/**
 * The shopper settled on a query: a suggestion tapped, «Найти» / «Показать все», or a pause on
 * the results. It goes to «Вы искали» and, once, to the shop's statistics.
 */
export function commitSearch(query: string, results: number | null): void {
  const q = query.trim();
  if (!q) return;
  saveHistory([q, ...parseHistory(rawHistory()).filter((h) => h.toLowerCase() !== q.toLowerCase())].slice(0, HISTORY_SIZE));
  if (results !== null) trackSearch(q, results);
}

/** The query once the shopper paused typing; null while it is shorter than MIN_LETTERS. */
function useSettled(query: string): string | null {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(() => setSettled(q.length >= MIN_LETTERS ? q : null), PAUSE_MS);
    return () => clearTimeout(t);
  }, [query]);
  return settled;
}

export interface Suggestions {
  /** The query the suggestions are for (null: not enough letters yet). */
  query: string | null;
  brands: Brand[];
  products: ProductPage | undefined;
  /** Products found for it (0 when only similar ones came back), null while loading. */
  found: number | null;
  loading: boolean;
}

export function useSuggestions(text: string): Suggestions {
  const query = useSettled(text);
  const brands = useApi<Brand[]>(query ? "/brands" : null, { query: { q: query ?? "" } });
  const products = useApi<ProductPage>(query ? "/products" : null, {
    query: { q: query ?? "", page_size: SUGGESTED },
  });
  const loading = !!query && (products.loading || brands.loading);
  const found =
    query && products.data && !products.loading ? (products.data.similar ? 0 : products.data.total) : null;
  return {
    query,
    brands: (query && brands.data && !brands.loading ? brands.data : []).slice(0, 4),
    products: query && !products.loading ? products.data : undefined,
    found,
    loading,
  };
}

/** Commit a search once the shopper has looked at its results for a moment. `opened` is a query
 *  the screen was opened with (a /search?q= link) and the shopper hasn't touched: not committed
 *  by itself, since following a link is not a search typed. */
export function useCommitOnPause(s: Suggestions, opened?: string | null): void {
  const skip = !!opened && s.query === opened.trim();
  useEffect(() => {
    if (!s.query || s.found === null || skip) return;
    const q = s.query;
    const found = s.found;
    const t = setTimeout(() => commitSearch(q, found), 1500);
    return () => clearTimeout(t);
  }, [s.query, s.found, skip]);
}
