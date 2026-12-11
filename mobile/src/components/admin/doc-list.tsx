import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { View } from "react-native";
import { SearchBox, Segmented } from "@/components/admin/kit";
import type { DocumentStatus } from "@/lib/admin-types";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

/** Documents (receipts, stock counts) shown at once; «Показать ещё» loads the next ones. */
export const DOC_PAGE = 30;

export type DocFilter = "all" | DocumentStatus;

/**
 * A list of documents, newest first, filtered by status and a search, a page at a time (the
 * site's lib/use-doc-list.ts). The API answers a plain list: asking for one more than a page
 * tells whether there is a next one.
 */
export function useDocList<T>(path: string, status: DocFilter, q: string) {
  const { ready } = useAuth();
  const query = useInfiniteQuery({
    queryKey: [path, { status, q, paged: true }],
    queryFn: ({ pageParam }) =>
      api<T[]>(path, {
        query: {
          status: status === "all" ? undefined : status,
          q: q || undefined,
          limit: DOC_PAGE + 1,
          offset: pageParam,
        },
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length > DOC_PAGE ? pages.length * DOC_PAGE : undefined,
    placeholderData: keepPreviousData,
    enabled: ready,
  });
  const items = query.data?.pages.flatMap((p) => p.slice(0, DOC_PAGE));
  return {
    items,
    more: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => void query.fetchNextPage(),
    error: query.error,
    refetch: () => void query.refetch(),
    refreshing: query.isRefetching && !query.isFetchingNextPage,
    filtered: status !== "all" || q !== "",
  };
}

/** «Все / Черновики / Проведённые» and a search over the documents. */
export function DocListBar({
  status,
  onStatus,
  q,
  onQ,
  draftLabel = "Черновики",
  placeholder,
}: {
  status: DocFilter;
  onStatus: (s: DocFilter) => void;
  q: string;
  onQ: (q: string) => void;
  draftLabel?: string;
  placeholder: string;
}) {
  return (
    <View style={{ gap: 8, marginHorizontal: -16 }}>
      <Segmented
        value={status}
        onChange={onStatus}
        options={[
          { value: "all", label: "Все" },
          { value: "draft", label: draftLabel },
          { value: "posted", label: "Проведённые" },
        ]}
      />
      <View style={{ paddingHorizontal: 16 }}>
        <SearchBox value={q} onChange={onQ} placeholder={placeholder} />
      </View>
    </View>
  );
}
