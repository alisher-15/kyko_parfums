"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import { useAuth } from "./auth";
import type { DocumentStatus } from "./types";

/** Documents (receipts, stock counts) shown at once; «Показать ещё» loads the next ones. */
export const DOC_PAGE = 30;

export type DocFilter = "" | DocumentStatus;

/**
 * A list of documents, newest first, filtered by status and a search, a page at a time. The API
 * answers a plain list: asking for one more than a page tells whether there is a next one.
 */
export function useDocList<T>(path: string, status: DocFilter, search: string) {
  const { loading: authLoading } = useAuth();
  const [q, setQ] = useState(search.trim());
  const [error, setError] = useState<string | null>(null);
  const filter = `${status}|${q}`;
  // The rows loaded for one filter; another filter's rows are never shown or added to.
  const [list, setList] = useState<{ filter: string; items: T[]; more: boolean } | null>(null);
  // «Показать ещё» of this filter. A new filter (or coming back to one paged before) starts
  // from the first page: the paging is reset while rendering, as soon as the filter changes.
  const [paging, setPaging] = useState({ filter, offset: 0 });
  if (paging.filter !== filter) setPaging({ filter, offset: 0 });
  const offset = paging.filter === filter ? paging.offset : 0;

  // The search waits for a pause in typing.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const key = `${status}|${q}`;
    api<T[]>(path, { query: { status: status || undefined, q: q || undefined, limit: DOC_PAGE + 1, offset } })
      .then((page) => {
        if (cancelled) return;
        setList((before) => ({
          filter: key,
          items: [...(offset && before?.filter === key ? before.items : []), ...page.slice(0, DOC_PAGE)],
          more: page.length > DOC_PAGE,
        }));
        setError(null);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [path, status, q, offset, authLoading]);

  const items = list && list.filter === filter ? list.items : null;
  return {
    items,
    more: !!items && !!list?.more,
    error,
    loadMore: () => setPaging({ filter, offset: items?.length ?? 0 }),
    filtered: !!status || !!q,
  };
}
