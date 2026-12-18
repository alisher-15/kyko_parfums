"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ErrorBox } from "@/components/ui";
import { categoryHref, childrenOf } from "@/lib/categories";
import { plural } from "@/lib/format";
import type { ApiError } from "@/lib/api";
import type { Category, Page, ProductListItem } from "@/lib/types";
import { useApi, useApiAll } from "@/lib/use-api";
import { EntryTile, FIXED_TILES, tileRequests } from "../home-sections";

// The root of «Каталог» (/categories) as a catalog's first level (Baymard): almost everything the shop sells
// is perfume, so «Для кого» and the perfume rows lead and the small sections stay folded below.
// Gender is a filter of the one perfume catalog, not a copy of the tree: the tiles open
// /catalog?gender=…. Every list starts with all of its products, and every entry says how many
// it has; an entry with none is left out. The app's «Каталог» tab has the same tree.

const GENDERS = FIXED_TILES.filter((t) => ["female", "male", "unisex"].includes(t.key));
const byKey = (key: string) => FIXED_TILES.findIndex((t) => t.key === key);

/**
 * What a screen reader says for an entry: «Все ароматы, 375 товаров» (or the note), not the
 * name and the number run together («Все ароматы375»).
 */
function spoken(name: string, count?: number, note?: string): string | undefined {
  if (note) return `${name}, ${note}`;
  if (count === undefined) return undefined;
  return `${name}, ${count} ${plural(count, "товар", "товара", "товаров")}`;
}

/**
 * One line of a list: the name, its count (or a note), and an arrow. `name` is the label's
 * words when the label is not plain text.
 */
function Row({
  href,
  label,
  name,
  count,
  note,
}: {
  href: string;
  label: ReactNode;
  name?: string;
  count?: number;
  note?: string;
}) {
  const words = name ?? (typeof label === "string" ? label : undefined);
  return (
    <Link
      href={href}
      aria-label={words === undefined ? undefined : spoken(words, count, note)}
      className="flex items-center gap-3 px-4 py-3 hover:bg-pearl"
    >
      <span className="min-w-0 flex-1">{label}</span>
      <span className="shrink-0 text-sm text-muted">{note ?? count}</span>
      <span aria-hidden className="shrink-0 text-lg leading-none text-gold">
        ›
      </span>
    </Link>
  );
}

function RowsSkeleton({ rows }: { rows: number }) {
  return (
    <div aria-hidden className="divide-y divide-line">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="px-4 py-3.5">
          <div className="h-3.5 w-2/5 animate-pulse rounded bg-gold-soft" />
        </div>
      ))}
    </div>
  );
}

/**
 * A folded section (native <details>, so it opens with a keyboard and without JS): all its
 * products first, then its groups. A group with groups of its own opens them step by step
 * (`/categories?parent=`), as before.
 */
function SectionRows({ tree, section }: { tree: Category[]; section: Category }) {
  const groups = childrenOf(tree, section.id);
  if (groups.length === 0) {
    return (
      <Row
        href={`/catalog?category_id=${section.id}`}
        label={<span className="font-serif text-lg font-semibold">{section.name}</span>}
        name={section.name}
        count={section.product_count}
      />
    );
  }
  return (
    <details className="group">
      <summary
        aria-label={spoken(section.name, section.product_count)}
        className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-pearl [&::-webkit-details-marker]:hidden"
      >
        <span className="min-w-0 flex-1 font-serif text-lg font-semibold">{section.name}</span>
        <span className="shrink-0 text-sm text-muted">{section.product_count}</span>
        <span aria-hidden className="shrink-0 text-lg leading-none text-gold transition group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="divide-y divide-line border-t border-line bg-cream/60 pl-3">
        <Row
          href={`/catalog?category_id=${section.id}`}
          label="Все товары раздела"
          count={section.product_count}
        />
        {groups.map((g) => (
          <Row key={g.id} href={categoryHref(tree, g)} label={g.name} count={g.product_count} />
        ))}
      </div>
    </details>
  );
}

export function CategoryTree({ tree: data, error }: { tree: Category[] | undefined; error: ApiError | null }) {
  // Without the sections (an error), the gender tiles and the perfume rows still work.
  const tree = data ?? (error ? [] : undefined);
  const sections = tree ? childrenOf(tree, null) : [];
  const perfume = sections.find((c) => c.kind === "perfume");
  const others = sections.filter((c) => c !== perfume);
  // The same requests as the home page's «С чего начнём?» tiles: a count and the top product.
  const counts = useApiAll<Page<ProductListItem>>(tileRequests(FIXED_TILES));
  // A shop without a perfume section: «Все ароматы» is the whole catalog.
  const all = useApi<Page<ProductListItem>>(tree && !perfume ? "/products" : null, {
    query: { sort: "popular", page_size: 1 },
  });
  const total = (key: string) => counts?.[byKey(key)]?.total ?? 0;

  const genders = counts
    ? GENDERS.flatMap((tile) => {
        const page = counts[byKey(tile.key)];
        return page && page.total > 0 ? [{ tile, page }] : [];
      })
    : null;

  const perfumeRows =
    counts && tree && (perfume || all.data || all.error)
      ? [
          {
            href: perfume ? `/catalog?category_id=${perfume.id}` : "/catalog",
            label: "Все ароматы",
            count: perfume ? perfume.product_count : (all.data?.total ?? 0),
          },
          { href: "/catalog?top=true", label: "Ниша и люкс", count: total("top") },
          { href: "/catalog?tester=true", label: "Тестеры", count: total("tester"), note: "дешевле флакона" },
          { href: "/catalog?decant=true", label: "Распивы", count: total("decant") },
          ...(perfume
            ? childrenOf(tree, perfume.id).map((g) => ({
                href: categoryHref(tree, g),
                label: g.name,
                count: g.product_count,
              }))
            : []),
        ].filter((r) => r.count > 0)
      : null;

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="mb-5 font-serif text-3xl font-bold sm:text-4xl">Каталог</h1>
      {error && (
        <div className="mb-4">
          <ErrorBox>{error.message}</ErrorBox>
        </div>
      )}
      <nav aria-label="Категории" className="space-y-4">
        {/* Who it's for: the gender filter of the whole perfume catalog, on velvet. Shown while
            the counts load; left out once they say no perfume has a gender (as in the app). */}
        {(!genders || genders.length > 0) && (
          <section aria-label="Для кого" className="velvet rounded-xl p-4 md:p-6">
            <h2 className="mb-3 font-serif text-2xl font-semibold text-pearl md:text-3xl">Для кого</h2>
            <div aria-busy={!genders} className="grid grid-cols-3 gap-2 md:gap-3">
              {genders
                ? genders.map(({ tile, page }) => (
                    <EntryTile key={tile.key} tile={tile} data={page} small={false} />
                  ))
                : GENDERS.map((t) => (
                    <div key={t.key} aria-hidden className="aspect-square animate-pulse rounded-md bg-white/15" />
                  ))}
            </div>
          </section>
        )}

        <details open className="group overflow-hidden rounded-xl bg-white">
          <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
            <span className="flex-1 font-serif text-2xl font-semibold">{perfume?.name ?? "Парфюмерия"}</span>
            <span aria-hidden className="text-lg leading-none text-gold transition group-open:rotate-90">
              ›
            </span>
          </summary>
          <div className="border-t border-line">
            {perfumeRows ? (
              <div className="divide-y divide-line">
                {perfumeRows.map((r) => (
                  <Row key={r.href} {...r} />
                ))}
              </div>
            ) : (
              <RowsSkeleton rows={4} />
            )}
          </div>
        </details>

        {others.length > 0 && (
          <div className="divide-y divide-line overflow-hidden rounded-xl bg-white">
            {others.map((s) => (
              <SectionRows key={s.id} tree={tree ?? []} section={s} />
            ))}
          </div>
        )}

        <div className="divide-y divide-line overflow-hidden rounded-xl bg-white">
          <Row href="/brands" label="Все бренды" />
          <Row href="/catalog" label="Все товары" />
        </div>
      </nav>
    </div>
  );
}
