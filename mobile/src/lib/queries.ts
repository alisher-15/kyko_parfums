import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  useQuery,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { useState } from "react";
import { api, type Query } from "./api";
import { useAuth } from "./auth";
import type { CartItem } from "./cart";
import type { Page, ProductPage, ProductSort, Quote } from "./types";

/**
 * A GET request through React Query. It waits until the saved session is read, so the first
 * response already has the customer's prices; `path = null` skips the request. With
 * `keepPrevious`, a new query (another period, another filter) keeps showing the last answer
 * until its own arrives (`isPlaceholderData` while it loads), as the site's useApi does, instead
 * of `data` going back to undefined and the screen to a spinner.
 */
export function useApi<T>(
  path: string | null,
  query?: Query,
  options?: Omit<UseQueryOptions<T>, "queryKey" | "queryFn"> & { keepPrevious?: boolean },
) {
  const { ready } = useAuth();
  const { enabled = true, keepPrevious = false, ...rest } = options ?? {};
  return useQuery<T>({
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    ...rest,
    queryKey: [path, query ?? null],
    queryFn: () => api<T>(path as string, { query }),
    enabled: ready && path !== null && enabled === true,
  });
}

/**
 * Several GETs answered together: `undefined` until every one has come back, so a block built
 * from them appears whole instead of piece by piece. A request that fails is `null` in its place;
 * `requests = null` skips them all. Each is cached like `useApi` with the same path and query.
 */
export function useApiAll<T>(
  requests: { path: string; query?: Query }[] | null,
): (T | null)[] | undefined {
  const { ready } = useAuth();
  return useQueries({
    queries: (requests ?? []).map((r) => ({
      queryKey: [r.path, r.query ?? null],
      queryFn: () => api<T>(r.path, { query: r.query }),
      enabled: ready,
    })),
    combine: (results) =>
      !ready || requests === null || results.some((r) => r.isPending)
        ? undefined
        : results.map((r) => (r.isError ? null : (r.data ?? null))),
  });
}

export interface ProductFilters {
  q?: string;
  brand_id?: number[];
  gender?: string[];
  category?: string[];
  /** A catalog section or group: its whole subtree. */
  category_id?: number;
  type?: string[];
  min_price?: number;
  max_price?: number;
  is_new?: boolean;
  on_sale?: boolean;
  /** Products with a tester cheaper than its bottle. */
  tester?: boolean;
  /** Products with a decant (распив) on sale. */
  decant?: boolean;
  /** The top houses' products («Ниша и люкс»). */
  top?: boolean;
  /** These products only («Вы смотрели»). */
  id?: number[];
  promotion_id?: number;
  sort?: ProductSort;
}

const PAGE_SIZE = 24;

/** The catalog, page after page as the customer scrolls. */
export function useProducts(filters: ProductFilters) {
  const { ready } = useAuth();
  return useInfiniteQuery({
    queryKey: ["/products", "infinite", filters],
    queryFn: ({ pageParam }) =>
      api<ProductPage>("/products", {
        query: { ...filters, page: pageParam, page_size: PAGE_SIZE },
      }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page * last.page_size < last.total ? last.page + 1 : undefined,
    enabled: ready,
    placeholderData: keepPreviousData,
  });
}

/** The server's prices for the cart: tiers, promotions, hints and the total. */
export function useQuote(items: CartItem[]) {
  const { ready } = useAuth();
  const body = items.map((i) => ({ variant_id: i.variantId, quantity: i.quantity }));
  return useQuery({
    queryKey: ["/cart/quote", body],
    queryFn: () => api<Quote>("/cart/quote", { body: { items: body } }),
    enabled: ready && body.length > 0,
    placeholderData: keepPreviousData,
  });
}

/** An admin list (orders, users, products, receipts…), page after page as staff scroll. */
export function usePages<T>(path: string, query: Query = {}, pageSize = 30) {
  const { ready } = useAuth();
  return useInfiniteQuery({
    queryKey: [path, "pages", query],
    queryFn: ({ pageParam }) =>
      api<Page<T>>(path, { query: { ...query, page: pageParam, page_size: pageSize } }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page * last.page_size < last.total ? last.page + 1 : undefined,
    enabled: ready,
    placeholderData: keepPreviousData,
  });
}

/** Pull to refresh: the spinner shows until `reload` has finished. */
export function usePullToRefresh(reload: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = () => {
    setRefreshing(true);
    void reload()
      .catch(() => undefined)
      .finally(() => setRefreshing(false));
  };
  return { refreshing, onRefresh };
}
