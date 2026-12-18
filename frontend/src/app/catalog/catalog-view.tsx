"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  startTransition,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { FilterIcon } from "@/components/icons";
import { ProductCard } from "@/components/ProductCard";
import { Empty, ErrorBox, Pagination, Spinner } from "@/components/ui";
import { trackSearch } from "@/lib/analytics";
import { childrenOf, pathOf, useCategories } from "@/lib/categories";
import { CURRENCY, GENDER_LABELS, dayMonth, money, percentOff, plural } from "@/lib/format";
import { catalogHeading, type CatalogNames } from "@/lib/catalog-heading";
import type { Filters, ProductPage, PromotionPublic } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const PAGE_SIZE = 24;
// «Группа ароматов» shows the commonest groups, the rest behind «Ещё».
const GROUPS_SHOWN = 8;

const SORTS = [
  { value: "default", label: "По умолчанию" },
  { value: "price_asc", label: "Сначала дешевле" },
  { value: "price_desc", label: "Сначала дороже" },
  { value: "name", label: "По названию" },
  { value: "new", label: "Новинки" },
  { value: "popular", label: "Популярные" },
];

/** `names`: the list's name the server read (a section's, a brand's, a promotion's), for the
 *  heading until the browser has its own lists. */
export function CatalogView({ names = {} }: { names?: CatalogNames }) {
  const committed = useSearchParams().toString();
  // A ticked filter shows at once (and its products start loading); the URL catches up when the
  // navigation completes, so a box doesn't untick itself in between.
  const [search, setOptimisticSearch] = useOptimistic(committed);
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const router = useRouter();
  const pathname = usePathname();
  const [showFilters, setShowFilters] = useState(false);

  const query = useMemo(
    () => ({
      q: params.get("q") ?? undefined,
      brand_id: params.getAll("brand_id"),
      gender: params.getAll("gender"),
      type: params.getAll("type"),
      // The olfactory group («Группа ароматов»), Product.category.
      category: params.getAll("category"),
      min_price: params.get("min_price") ?? undefined,
      max_price: params.get("max_price") ?? undefined,
      is_new: params.get("is_new") === "true" || undefined,
      on_sale: params.get("on_sale") === "true" || undefined,
      tester: params.get("tester") === "true" || undefined,
      decant: params.get("decant") === "true" || undefined,
      top: params.get("top") === "true" || undefined,
      promotion_id: params.get("promotion_id") ?? undefined,
      category_id: params.get("category_id") ?? undefined,
      sort: params.get("sort") ?? undefined,
      page: Number(params.get("page") ?? 1),
      page_size: PAGE_SIZE,
    }),
    [params],
  );

  const products = useApi<ProductPage>("/products", { query });
  // The shop's own statistics: each search once, with what it found. Only similar products
  // count as nothing found: that is what shoppers want and the shop doesn't have.
  const searched = useRef<string | null>(null);
  const found =
    products.data && !products.loading ? (products.data.similar ? 0 : products.data.total) : null;
  useEffect(() => {
    const q = query.q?.trim();
    if (!q || found === null || (query.page ?? 1) > 1 || searched.current === q) return;
    searched.current = q;
    trackSearch(q, found);
  }, [query.q, query.page, found]);
  // Within a section the filters offer only what it has (no «Для кого» for most cosmetics).
  const filters = useApi<Filters>("/filters", {
    query: { category_id: query.category_id },
  });
  const tree = useCategories();
  const node = query.category_id
    ? tree?.find((c) => String(c.id) === query.category_id)
    : undefined;
  const path = node && tree ? pathOf(tree, node.id) : [];
  // Chips under the title: a node's groups; on a group without groups of its own, its siblings
  // (the other groups of its section). A section without groups has none: its siblings are
  // other sections («Наборы», «Аксессуары»), not its subsections.
  const chipParent = node
    ? childrenOf(tree ?? [], node.id).length
      ? node.id
      : node.parent_id
    : null;
  const chips =
    tree && node && chipParent !== null && !query.q && !query.promotion_id ? childrenOf(tree, chipParent) : [];
  const promotion = useApi<PromotionPublic>(
    query.promotion_id ? `/promotions/${encodeURIComponent(query.promotion_id)}` : null,
  );

  const update = (mutate: (p: URLSearchParams) => void, resetPage = true) => {
    const next = new URLSearchParams(search);
    mutate(next);
    if (resetPage) next.delete("page");
    const qs = next.toString();
    startTransition(() => {
      setOptimisticSearch(qs);
      router.replace(`${pathname}?${qs}`, { scroll: false });
    });
  };

  const toggle = (key: string, value: string) =>
    update((p) => {
      const values = p.getAll(key);
      p.delete(key);
      const nextValues = values.includes(value)
        ? values.filter((v) => v !== value)
        : [...values, value];
      nextValues.forEach((v) => p.append(key, v));
    });

  const activeCount =
    query.brand_id.length +
    query.gender.length +
    query.type.length +
    query.category.length +
    (query.min_price ? 1 : 0) +
    (query.max_price ? 1 : 0) +
    (query.is_new ? 1 : 0) +
    (query.on_sale ? 1 : 0) +
    (query.tester ? 1 : 0) +
    (query.decant ? 1 : 0) +
    (query.top ? 1 : 0) +
    (query.promotion_id ? 1 : 0);

  const total = products.data?.total ?? 0;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          {path.length > 0 && (
            <nav
              aria-label="Разделы"
              className="mb-1 flex flex-wrap items-center gap-1 text-sm text-muted"
            >
              {/* The trail starts at the catalog's sections, where «Каталог» in the header leads. */}
              <Link href="/categories" className="hover:text-ink">
                Каталог
              </Link>
              {path.slice(0, -1).map((c) => (
                <span key={c.id}>
                  {" / "}
                  <Link
                    href={`/catalog?category_id=${c.id}`}
                    className="hover:text-ink"
                  >
                    {c.name}
                  </Link>
                </span>
              ))}
            </nav>
          )}
          <h1 className="font-serif text-4xl font-bold">
            {catalogHeading(params, {
              section: node?.name ?? names.section,
              brand: filters.data?.brands.find((b) => String(b.id) === query.brand_id[0])?.name ?? names.brand,
              promotion: promotion.data?.title ?? names.promotion,
            })}
          </h1>
          {promotion.data && (
            <p className="mt-1 max-w-2xl text-sm">
              {promotion.data.discount_percent !== null && (
                <b className="text-gold">{percentOff(promotion.data.discount_percent)} </b>
              )}
              {promotion.data.ends_on && `до ${dayMonth(promotion.data.ends_on)}. `}
              {promotion.data.description}
            </p>
          )}
          {promotion.error && (
            <p className="mt-1 text-sm text-muted">Эта акция уже закончилась.</p>
          )}
          {products.data && (
            <p className="mt-1 text-sm text-muted">
              {total} {plural(total, "товар", "товара", "товаров")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            className="btn btn-outline btn-sm lg:hidden"
            onClick={() => setShowFilters(!showFilters)}
          >
            <FilterIcon width={16} height={16} /> Фильтры{activeCount ? ` (${activeCount})` : ""}
          </button>
          <select
            className="input w-auto rounded-full"
            value={query.sort ?? "default"}
            onChange={(e) => update((p) => p.set("sort", e.target.value))}
            aria-label="Сортировка"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {chips.length > 0 && (
        <div
          className="rail -mx-4 mb-6 flex gap-2 overflow-x-auto px-4 sm:-mx-6 sm:px-6"
          aria-label="Подразделы"
        >
          {node && chipParent === node.id && (
            <span className="shrink-0 rounded-full bg-ink px-4 py-1.5 text-sm text-white">
              Все
            </span>
          )}
          {chips.map((c) => (
            <Link
              key={c.id}
              href={`/catalog?category_id=${c.id}`}
              aria-current={node?.id === c.id ? "page" : undefined}
              className={`shrink-0 rounded-full border px-4 py-1.5 text-sm ${
                node?.id === c.id
                  ? "border-ink bg-ink text-white"
                  : "border-line bg-white hover:border-gold"
              }`}
            >
              {c.name}
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-[260px_1fr]">
        <aside className={`${showFilters ? "block" : "hidden"} lg:block`}>
          {filters.data && (
            <FilterPanel
              // The price fields start from the address: a header link or Back that changes it
              // must not leave an old limit typed in.
              key={`${query.min_price ?? ""}-${query.max_price ?? ""}`}
              filters={filters.data}
              query={query}
              toggle={toggle}
              update={update}
              activeCount={activeCount}
            />
          )}
        </aside>

        <section>
          {products.error && <ErrorBox>{products.error.message}</ErrorBox>}
          {products.loading && !products.data && <Spinner />}
          {products.data && products.data.items.length === 0 && (
            <Empty title="Ничего не найдено">Попробуйте изменить фильтры или запрос.</Empty>
          )}
          {products.data?.similar && (
            <p className="mb-4 text-sm text-muted">
              Точно по запросу «{query.q}» ничего нет. Похожие товары:
            </p>
          )}
          <div
            className={`grid grid-cols-2 gap-4 md:grid-cols-3 ${products.loading ? "opacity-60" : ""}`}
          >
            {products.data?.items.map((p) => (
              <ProductCard key={p.id} product={p} decant={!!query.decant} />
            ))}
          </div>
          {products.data && (
            <Pagination
              page={query.page}
              total={products.data.total}
              pageSize={PAGE_SIZE}
              // Real links, so search engines follow the pages; a click still stays in the list.
              href={(page) => {
                const next = new URLSearchParams(search);
                if (page > 1) next.set("page", String(page));
                else next.delete("page");
                const qs = next.toString();
                return qs ? `${pathname}?${qs}` : pathname;
              }}
              onChange={(page) => {
                update((p) => p.set("page", String(page)), false);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function FilterGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-line py-4">
      <div className="label mb-2">{title}</div>
      {children}
    </div>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 py-1 text-sm">
      <input type="checkbox" checked={checked} onChange={onChange} className="accent-gold" />
      <span className="flex-1">{children}</span>
    </label>
  );
}

function FilterPanel({
  filters,
  query,
  toggle,
  update,
  activeCount,
}: {
  filters: Filters;
  query: {
    brand_id: string[];
    gender: string[];
    type: string[];
    category: string[];
    min_price?: string;
    max_price?: string;
    is_new?: boolean;
    on_sale?: boolean;
    tester?: boolean;
    decant?: boolean;
    top?: boolean;
  };
  toggle: (key: string, value: string) => void;
  update: (mutate: (p: URLSearchParams) => void) => void;
  activeCount: number;
}) {
  const [brandSearch, setBrandSearch] = useState("");
  const [allGroups, setAllGroups] = useState(false);
  // The commonest groups first, eight until «Ещё»; an older server sends only the names.
  const groups = filters.category_counts ?? filters.categories.map((name) => ({ name, count: 0 }));
  const shownGroups =
    allGroups || groups.length <= GROUPS_SHOWN
      ? groups
      : groups.filter((g, i) => i < GROUPS_SHOWN || query.category.includes(g.name));
  const [minPrice, setMinPrice] = useState(query.min_price ?? "");
  const [maxPrice, setMaxPrice] = useState(query.max_price ?? "");

  const brands = filters.brands.filter((b) =>
    b.name.toLowerCase().includes(brandSearch.trim().toLowerCase()),
  );

  const applyPrice = (e: FormEvent) => {
    e.preventDefault();
    update((p) => {
      if (minPrice) p.set("min_price", minPrice);
      else p.delete("min_price");
      if (maxPrice) p.set("max_price", maxPrice);
      else p.delete("max_price");
    });
  };

  const flag = (key: "is_new" | "on_sale" | "tester" | "decant" | "top") =>
    update((p) => (p.get(key) === "true" ? p.delete(key) : p.set(key, "true")));

  return (
    <div className="card px-4">
      <FilterGroup title="Подборки">
        <Check checked={!!query.on_sale} onChange={() => flag("on_sale")}>
          Акции
        </Check>
        <Check checked={!!query.is_new} onChange={() => flag("is_new")}>
          Выбор Kyko
        </Check>
        <Check checked={!!query.tester} onChange={() => flag("tester")}>
          Тестеры
        </Check>
        <Check checked={!!query.decant} onChange={() => flag("decant")}>
          Распивы
        </Check>
        <Check checked={!!query.top} onChange={() => flag("top")}>
          Ниша и люкс
        </Check>
      </FilterGroup>

      {filters.genders.length > 0 && (
        <FilterGroup title="Для кого">
          {filters.genders.map((g) => (
            <Check key={g} checked={query.gender.includes(g)} onChange={() => toggle("gender", g)}>
              {GENDER_LABELS[g]}
            </Check>
          ))}
        </FilterGroup>
      )}

      <FilterGroup title={`Цена, ${CURRENCY}`}>
        <form onSubmit={applyPrice} className="flex items-center gap-2">
          <input
            className="input"
            inputMode="numeric"
            placeholder="от"
            value={minPrice}
            onChange={(e) => setMinPrice(e.target.value.replace(/\D/g, ""))}
          />
          <input
            className="input"
            inputMode="numeric"
            placeholder="до"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value.replace(/\D/g, ""))}
          />
          <button className="btn btn-outline btn-sm" type="submit">
            OK
          </button>
        </form>
        {filters.price_min !== null && filters.price_max !== null && (
          <p className="mt-1.5 text-xs text-muted">
            {money(filters.price_min)} — {money(filters.price_max)}
          </p>
        )}
      </FilterGroup>

      <FilterGroup title="Бренд">
        {filters.brands.length > 8 && (
          <input
            className="input mb-2"
            placeholder="Найти бренд"
            value={brandSearch}
            onChange={(e) => setBrandSearch(e.target.value)}
          />
        )}
        <div className="max-h-64 overflow-y-auto pr-1">
          {brands.map((b) => (
            <Check
              key={b.id}
              checked={query.brand_id.includes(String(b.id))}
              onChange={() => toggle("brand_id", String(b.id))}
            >
              {b.name} <span className="text-xs text-muted">{b.product_count}</span>
            </Check>
          ))}
        </div>
      </FilterGroup>

      {groups.length > 0 && (
        <FilterGroup title="Группа ароматов">
          {shownGroups.map((g) => (
            <Check
              key={g.name}
              checked={query.category.includes(g.name)}
              onChange={() => toggle("category", g.name)}
            >
              {g.name} {g.count > 0 && <span className="text-xs text-muted">{g.count}</span>}
            </Check>
          ))}
          {groups.length > GROUPS_SHOWN && (
            <button
              type="button"
              className="mt-1 text-sm text-gold-dark underline-offset-2 hover:underline"
              onClick={() => setAllGroups(!allGroups)}
            >
              {allGroups ? "Свернуть" : `Ещё ${groups.length - shownGroups.length}`}
            </button>
          )}
        </FilterGroup>
      )}

      {filters.types.length > 0 && (
        <FilterGroup title="Тип">
          <div className="flex flex-wrap gap-1.5">
            {filters.types.map((t) => (
              <button
                key={t}
                onClick={() => toggle("type", t)}
                className={`rounded-full border px-3 py-1 text-xs ${
                  query.type.includes(t)
                    ? "border-ink bg-ink text-white"
                    : "border-line bg-white hover:border-ink"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </FilterGroup>
      )}

      {activeCount > 0 && (
        <div className="py-4">
          <button
            className="btn btn-outline btn-sm w-full"
            onClick={() => {
              setMinPrice("");
              setMaxPrice("");
              update((p) =>
                [
                  "brand_id",
                  "gender",
                  "type",
                  "category",
                  "min_price",
                  "max_price",
                  "is_new",
                  "on_sale",
                  "tester",
                  "decant",
                  "top",
                  "promotion_id",
                ].forEach((k) => p.delete(k)),
              );
            }}
          >
            Сбросить фильтры
          </button>
        </div>
      )}
    </div>
  );
}
