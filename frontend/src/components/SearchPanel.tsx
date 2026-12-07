"use client";

import Link from "next/link";
import { ProductImage, Spinner } from "@/components/ui";
import { whatsappLink } from "@/lib/contacts";
import { useCurrency } from "@/lib/currency";
import { plural } from "@/lib/format";
import { type Suggestions, clearSearchHistory, commitSearch, useSearchHistory } from "@/lib/search";
import type { Brand } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/** «Показать все 12 товаров», «Показать все 2 товара»: what the button under the suggestions opens. */
export const showAll = (n: number) =>
  n === 1 ? "Открыть в каталоге" : `Показать все ${n} ${plural(n, "товар", "товара", "товаров")}`;

export const catalogSearch = (q: string) => (q.trim() ? `/catalog?q=${encodeURIComponent(q.trim())}` : "/catalog");

/**
 * What the search shows under the field: before typing «Вы искали» and the top brands; while
 * typing the brands and products it finds, «Показать все» and, when nothing is found, a question
 * in WhatsApp. Shared by the search page (phones) and the header's dropdown (computers).
 * `onPick`: called when the shopper follows a link (the dropdown closes).
 */
export function SearchPanel({
  text,
  suggestions: s,
  onPick,
  onPickQuery,
}: {
  text: string;
  suggestions: Suggestions;
  onPick?: () => void;
  /** A query from «Вы искали»: put it in the field. */
  onPickQuery: (q: string) => void;
}) {
  const { money } = useCurrency();
  const picked = () => {
    if (s.query) commitSearch(s.query, s.found);
    onPick?.();
  };

  if (!s.query) return <BeforeTyping onPickQuery={onPickQuery} onPick={onPick} short={!!text.trim()} />;
  if (s.loading && !s.products) return <Spinner label="Ищем…" />;

  const items = s.products?.items ?? [];
  if (!s.brands.length && !items.length) {
    return (
      <div className="space-y-3 p-4 text-sm">
        <p>Ничего не нашли по «{s.query}».</p>
        <a
          href={whatsappLink(`Здравствуйте! Есть ли у вас «${s.query}»?`)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={picked}
          className="btn btn-primary btn-sm"
        >
          Спросить в WhatsApp
        </a>
      </div>
    );
  }
  // Nothing matched the query word for word: the API sent the closest products instead
  // (`similar`), shown at once under a note rather than hidden behind a link.
  const similar = !!s.products?.similar && items.length > 0;

  return (
    <div className="py-2">
      {s.brands.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 py-2" aria-label="Бренды">
          {s.brands.map((b) => (
            <Link
              key={b.id}
              href={`/catalog?brand_id=${b.id}`}
              onClick={picked}
              className="rounded-full border border-line bg-white px-3 py-1 text-sm hover:border-ink"
            >
              {b.name} <span className="text-muted">· {b.product_count}</span>
            </Link>
          ))}
        </div>
      )}
      {similar && <p className="px-4 pt-2 pb-1 text-sm text-muted">Точных совпадений нет. Возможно, вы искали:</p>}
      <ul>
        {items.map((p) => (
          <li key={p.id}>
            <Link
              href={`/products/${p.id}`}
              onClick={picked}
              className="flex items-center gap-3 px-4 py-2 hover:bg-pearl"
            >
              <span className="block size-12 shrink-0 overflow-hidden rounded-md bg-white">
                <ProductImage src={p.image_url} alt="" seed={p.id} sizes={48} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-muted uppercase">{p.brand.name}</span>
                <span className="block truncate font-medium">{p.name}</span>
              </span>
              {p.min_price !== null && <span className="shrink-0 text-sm font-semibold">от {money(p.min_price)}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {items.length > 0 && (
        <Link
          href={catalogSearch(s.query)}
          onClick={picked}
          className="mx-4 mt-2 block rounded-md border border-line py-2 text-center text-sm font-semibold hover:border-ink"
        >
          {showAll(s.products?.total ?? 0)}
        </Link>
      )}
    </div>
  );
}

/** Before the shopper has typed two letters: «Вы искали» and the top brands. */
function BeforeTyping({
  onPickQuery,
  onPick,
  short,
}: {
  onPickQuery: (q: string) => void;
  onPick?: () => void;
  short: boolean;
}) {
  const history = useSearchHistory();
  const brands = useApi<Brand[]>("/brands");
  const top = (brands.data ?? []).filter((b) => b.is_top).slice(0, 12);
  return (
    <div className="space-y-4 p-4 text-sm">
      {short && <p className="text-muted">Введите ещё букву…</p>}
      {history.length > 0 && (
        <section>
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">Вы искали</h2>
            <button
              type="button"
              onClick={clearSearchHistory}
              className="text-xs text-muted underline"
            >
              Очистить
            </button>
          </div>
          <ul className="mt-1">
            {history.map((q) => (
              <li key={q}>
                <button
                  type="button"
                  onClick={() => onPickQuery(q)}
                  className="w-full py-1.5 text-left hover:underline"
                >
                  {q}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {top.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold tracking-wide text-muted uppercase">Популярные бренды</h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {top.map((b) => (
              <Link
                key={b.id}
                href={`/catalog?brand_id=${b.id}`}
                onClick={onPick}
                className="rounded-full border border-line bg-white px-3 py-1 hover:border-ink"
              >
                {b.name}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
