"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useRef, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { BrandFilter } from "@/components/admin/BrandFilter";
import { CameraScanner } from "@/components/admin/CameraScanner";
import type { ScanResult } from "@/components/admin/ScanResultCard";
import { ErrorBox, Pagination, ProductImage, Spinner, SuccessBox } from "@/components/ui";
import { api, downloadFile } from "@/lib/api";
import { GENDER_LABELS, emptyDecantsNote, isEmptyDecant, money, volumeLabel } from "@/lib/format";
import { PICK_LIMIT_TEXT, bulkQuestion, markupLabel, pickAll, pickOne } from "@/lib/product-admin";
import { PRODUCTS_LIST, rememberProductsList } from "@/lib/products-list";
import { normalizeScan } from "@/lib/scan-code";
import { findScanned, summaryHref, type ScanHit } from "@/lib/scan-summary";
import { categoryOptions, fullName, sectionChoices } from "@/lib/categories";
import type {
  AdminCategory,
  AdminProduct,
  AdminVariant,
  Brand,
  Gender,
  Page,
  ProductsBulkAction,
  ProductsBulkResult,
} from "@/lib/types";
import { useApi } from "@/lib/use-api";

const PAGE_SIZE = 50;

type Filter =
  | "q"
  | "brand_id"
  | "category_id"
  | "is_active"
  | "no_variants"
  | "backordered"
  | "is_new"
  | "no_photo"
  | "no_barcode"
  | "price_check"
  | "stock_state"
  | "no_cost"
  | "not_sold"
  | "gender"
  | "type"
  | "sort"
  | "page";

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

/** The list's orders (GET /admin/products?sort=…); "" is by brand and name. */
const SORTS: [string, string][] = [
  ["", "По бренду и названию"],
  ["new", "Сначала новые"],
  ["updated", "Недавно изменённые"],
  ["stock_asc", "Остаток: меньше"],
  ["stock_desc", "Остаток: больше"],
  ["price_asc", "Цена: дешевле"],
  ["price_desc", "Цена: дороже"],
];

/** The checkboxes behind «Ещё фильтры». */
const CHECKS: [Filter, string][] = [
  ["not_sold", "Не продаётся на сайте"],
  ["no_cost", "Без себестоимости"],
  ["no_variants", "Без цен/объёмов"],
  ["is_new", "Выбор Kyko"],
  ["no_photo", "Без фото"],
  ["no_barcode", "Без штрихкода"],
];

const ACTIVE_LABELS: Record<string, string> = { true: "На сайте", false: "Скрытые" };
const PRICE_LABELS: Record<string, string> = {
  below_cost: "Цена ниже себестоимости",
  markup_down: "Наценка упала",
  markup_up: "Наценка выросла",
};
const STOCK_LABELS: Record<string, string> = {
  few: "Мало (1–5 шт.)",
  out: "Нет в наличии",
  in: "В наличии",
  minus: "Нужно заказать (в минусе)",
};

/** «12 000 ₸ · +60%»: a volume's cost and its retail markup, for the owner's column; a price
 * below the cost reads «−20%» in red. */
function CostLine({ v }: { v: AdminVariant }) {
  if (v.cost_price === null || v.cost_price === undefined) return <>—</>;
  const markup = markupLabel(v.cost_price, v.retail_price);
  return (
    <>
      {money(v.cost_price)}
      {markup && <span className={markup.startsWith("−") ? "font-semibold text-red-700" : ""}> · {markup}</span>}
    </>
  );
}

/**
 * The search, filters and page are the URL's (/admin/products?no_photo=true&page=2), so the list
 * comes back as it was after opening a product: by the browser's back button, and by the
 * product's «← К списку товаров», which leads to the list last shown here.
 */
export function ProductsAdmin() {
  const committed = useSearchParams().toString();
  // A changed filter shows at once; the URL catches up when the navigation completes.
  const [query, setOptimisticQuery] = useOptimistic(committed);
  const params = new URLSearchParams(query);
  const router = useRouter();
  const search = params.get("q") ?? "";
  const brandId = params.get("brand_id") ?? "";
  const categoryId = params.get("category_id") ?? "";
  const active = params.get("is_active") ?? "";
  const noVariants = params.get("no_variants") === "true";
  const onlyNew = params.get("is_new") === "true";
  const noPhoto = params.get("no_photo") === "true";
  const noBarcode = params.get("no_barcode") === "true";
  const priceCheck = params.get("price_check") ?? "";
  // «Нужно заказать» is the «В минусе» of the stock filter; old links say backordered=true.
  const stockState = params.get("stock_state") ?? (params.get("backordered") === "true" ? "minus" : "");
  const noCost = params.get("no_cost") === "true";
  const notSold = params.get("not_sold") === "true";
  const gender = params.get("gender") ?? "";
  const ptype = params.get("type") ?? "";
  const sort = params.get("sort") ?? "";
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  useEffect(() => {
    rememberProductsList(committed ? `${PRODUCTS_LIST}?${committed}` : PRODUCTS_LIST);
  }, [committed]);

  /** Changes the list's URL; any change but the page itself starts from page 1. */
  const setFilters = (changes: Partial<Record<Filter, string | number | boolean>>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(changes)) {
      if (value === "" || value === false) next.delete(key);
      else next.set(key, String(value));
    }
    // The old backordered=true is the «В минусе» of the stock filter: changed or cleared with it.
    if ("stock_state" in changes) next.delete("backordered");
    if (!("page" in changes) || next.get("page") === "1") next.delete("page");
    const qs = next.toString();
    startTransition(() => {
      setOptimisticQuery(qs);
      router.replace(qs ? `${PRODUCTS_LIST}?${qs}` : PRODUCTS_LIST, { scroll: false });
    });
  };

  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  /** The products of the current search and filters, in the import format. */
  const exportList = async () => {
    const filters = new URLSearchParams(query);
    filters.delete("page");
    const qs = filters.toString();
    const day = new Date().toISOString().slice(0, 10);
    setExporting(true);
    setExportError(null);
    try {
      await downloadFile(
        `/admin/products/export${qs ? `?${qs}` : ""}`,
        `catalog_${day}${qs ? "_filtered" : ""}.xlsx`,
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  // Counted within the chosen section (its subtree), so a cosmetics section offers its own brands.
  const brands = useApi<Brand[]>("/admin/brands", { query: { category_id: categoryId } });
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const sectionOf = (p: AdminProduct) =>
    p.category_id && tree.data ? fullName(tree.data, p.category_id) : null;
  const { data, error, loading, reload } = useApi<Page<AdminProduct>>("/admin/products", {
    query: {
      q: search,
      brand_id: brandId,
      category_id: categoryId,
      is_active: active,
      no_variants: noVariants || undefined,
      is_new: onlyNew || undefined,
      no_photo: noPhoto || undefined,
      no_barcode: noBarcode || undefined,
      price_check: priceCheck,
      stock_state: stockState,
      no_cost: noCost || undefined,
      not_sold: notSold || undefined,
      gender,
      type: ptype,
      sort,
      page,
      page_size: PAGE_SIZE,
    },
  });

  // Rows ticked for a bulk action: ids on this page (a new search or page starts over).
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkDone, setBulkDone] = useState<string | null>(null);
  const [selectedFor, setSelectedFor] = useState(query);
  if (selectedFor !== query) {
    setSelectedFor(query);
    setSelected(new Set());
  }
  const [pickNote, setPickNote] = useState<string | null>(null);
  const toggle = (id: number, on: boolean) => {
    setPickNote(null);
    if (on) {
      const next = pickOne(selected, id);
      if (next) setSelected(next);
      else setPickNote(PICK_LIMIT_TEXT);
      return;
    }
    const next = new Set(selected);
    next.delete(id);
    setSelected(next);
  };
  const pickPage = (on: boolean) => {
    if (!on) return setSelected(new Set());
    const { picked, cut } = pickAll([...new Set([...selected, ...pageIds])]);
    setSelected(picked);
    setPickNote(cut ? PICK_LIMIT_TEXT : null);
  };
  const pageIds = data?.items.map((p) => p.id) ?? [];
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  // The applied filters, each a chip with ×; «Сбросить фильтры» takes them all away.
  const brandName = brands.data?.find((b) => String(b.id) === brandId)?.name;
  const chips: { key: Filter; label: string }[] = [
    search && { key: "q" as Filter, label: `«${search}»` },
    brandId && { key: "brand_id" as Filter, label: brandName ?? "Бренд" },
    categoryId && {
      key: "category_id" as Filter,
      label: categoryId === "0" ? "Без раздела" : (tree.data && fullName(tree.data, Number(categoryId))) || "Раздел",
    },
    active && { key: "is_active" as Filter, label: ACTIVE_LABELS[active] ?? active },
    priceCheck && { key: "price_check" as Filter, label: PRICE_LABELS[priceCheck] ?? priceCheck },
    stockState && { key: "stock_state" as Filter, label: STOCK_LABELS[stockState] ?? stockState },
    gender && { key: "gender" as Filter, label: GENDER_LABELS[gender as Gender] ?? gender },
    ptype && { key: "type" as Filter, label: ptype },
    ...CHECKS.filter(([key]) => params.get(key) === "true").map(([key, label]) => ({ key, label })),
  ].filter((c): c is { key: Filter; label: string } => !!c);
  const moreCount = chips.filter((c) => !["q", "brand_id", "category_id"].includes(c.key)).length;
  const resetAll = () =>
    setFilters(Object.fromEntries(chips.map((c) => [c.key, ""])) as Partial<Record<Filter, string>>);

  return (
    <>
      <AdminHeader
        title={`Товары${data ? ` · ${data.total}` : ""}`}
        actions={
          <>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              disabled={exporting}
              onClick={exportList}
              title="Товары по текущему поиску и фильтрам, в формате импорта"
            >
              {exporting ? "Готовим файл…" : "Экспорт в Excel"}
            </button>
            <Link href="/admin/import" className="btn btn-outline btn-sm">
              Импорт
            </Link>
            <Link href="/admin/products/decants" className="btn btn-outline btn-sm">
              Цены распивов
            </Link>
            <Link href="/admin/products/new" className="btn btn-primary btn-sm">
              + Добавить товар
            </Link>
          </>
        }
      />
      <div className="card mb-4 flex flex-wrap items-center gap-3 p-3">
        <SearchForm
          key={search}
          search={search}
          onSearch={(q) => setFilters({ q })}
          onOpen={(href) => router.push(href)}
        />
        <select
          className="input w-auto"
          value={categoryId}
          onChange={(e) => setFilters({ category_id: e.target.value })}
          aria-label="Раздел"
        >
          <option value="">Все разделы</option>
          <option value="0">Без раздела</option>
          {tree.data &&
            sectionChoices(tree.data, { selected: Number(categoryId) || null }).options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
        </select>
        <BrandFilter brands={brands.data} value={brandId} onChange={(id) => setFilters({ brand_id: id })} />
        <select
          className="input w-auto"
          value={sort}
          onChange={(e) => setFilters({ sort: e.target.value })}
          aria-label="Порядок"
        >
          {SORTS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <MoreFilters count={moreCount}>
          <select
            className="input"
            value={active}
            onChange={(e) => setFilters({ is_active: e.target.value })}
            aria-label="На сайте"
          >
            <option value="">На сайте и скрытые</option>
            <option value="true">На сайте</option>
            <option value="false">Скрытые</option>
          </select>
          <select
            className="input"
            value={priceCheck}
            onChange={(e) => setFilters({ price_check: e.target.value })}
            aria-label="Проверка цен"
            title="Наценка сравнивается с той, что объём запомнил, когда цены ставили вручную; ±5 пунктов не в счёт"
          >
            <option value="">Цены: все</option>
            <option value="below_cost">Цена ниже себестоимости</option>
            <option value="markup_down">Наценка упала</option>
            <option value="markup_up">Наценка выросла</option>
          </select>
          <select
            className="input"
            value={stockState}
            onChange={(e) => setFilters({ stock_state: e.target.value })}
            aria-label="Остаток"
          >
            <option value="">Остаток: любой</option>
            <option value="few">Мало (1–5 шт.)</option>
            <option value="out">Нет в наличии</option>
            <option value="in">В наличии</option>
            <option value="minus">Нужно заказать (в минусе)</option>
          </select>
          <select
            className="input"
            value={gender}
            onChange={(e) => setFilters({ gender: e.target.value })}
            aria-label="Пол"
          >
            <option value="">Пол: любой</option>
            {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
              <option key={g} value={g}>
                {GENDER_LABELS[g]}
              </option>
            ))}
          </select>
          <select
            className="input"
            value={ptype}
            onChange={(e) => setFilters({ type: e.target.value })}
            aria-label="Тип"
          >
            <option value="">Тип: любой</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {CHECKS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={params.get(key) === "true"}
                onChange={(e) => setFilters({ [key]: e.target.checked } as Partial<Record<Filter, boolean>>)}
              />
              {label}
            </label>
          ))}
        </MoreFilters>
        {chips.length > 0 && (
          <button type="button" className="btn btn-outline btn-sm" onClick={resetAll}>
            Сбросить фильтры
          </button>
        )}
      </div>
      {chips.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2" aria-label="Выбранные фильтры">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              className="chip hover:border-ink"
              onClick={() => setFilters({ [c.key]: "" } as Partial<Record<Filter, string>>)}
              aria-label={`Убрать фильтр «${c.label}»`}
            >
              {c.label} <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

      {pickNote && <p className="mb-2 text-sm text-amber-800" role="status">{pickNote}</p>}
      {selected.size > 0 && (
        <BulkBar
          ids={[...selected]}
          tree={tree.data ?? []}
          onDone={(message) => {
            setSelected(new Set());
            setBulkDone(message);
            reload();
          }}
        />
      )}
      {bulkDone && selected.size === 0 && (
        <div className="mb-4">
          <SuccessBox>{bulkDone}</SuccessBox>
        </div>
      )}
      {exportError && <ErrorBox>{exportError}</ErrorBox>}
      {error && <ErrorBox>{error.message}</ErrorBox>}
      {loading && !data && <Spinner />}
      {data && (
        <div className={loading ? "opacity-60" : ""}>
          {/* Phones: each product is one big tappable card. */}
          <div className="space-y-3 md:hidden">
            {data.items.length > 0 && (
              <label className="flex min-h-11 items-center gap-3 px-1 text-sm">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-gold"
                  checked={allOnPage}
                  onChange={(e) => pickPage(e.target.checked)}
                />
                Выбрать все на странице
              </label>
            )}
            {data.items.map((p) => (
              <div key={p.id} className="flex items-start gap-2">
              {/* A 44 px target around the box: a missed tap must not open the card instead. */}
              <label className="mt-2 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-gold"
                  checked={selected.has(p.id)}
                  onChange={(e) => toggle(p.id, e.target.checked)}
                  aria-label={`Выбрать «${p.name}»`}
                />
              </label>
              <Link
                href={`/admin/products/${p.id}`}
                className="card flex min-w-0 flex-1 gap-3 p-3 active:bg-cream"
              >
                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-white">
                  <ProductImage src={p.image_url ?? p.variants[0]?.photo_url} alt={p.name} seed={p.id} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs text-muted">{p.brand.name}</div>
                      <div className="font-semibold">{p.name}</div>
                      {sectionOf(p) && <div className="text-xs text-muted">{sectionOf(p)}</div>}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span className={`chip ${p.is_active ? "text-emerald-800" : ""}`}>
                        {p.is_active ? "На сайте" : "Скрыт"}
                      </span>
                      {p.is_new && <span className="chip text-gold-dark">Выбор Kyko</span>}
                      <NotSold product={p} />
                    </div>
                  </div>
                  <div className="mt-1 space-y-0.5 text-xs">
                    {p.variants.length === 0 ? (
                      <span className="text-amber-700">нет объёмов и цен</span>
                    ) : (
                      <>
                        {p.variants.filter((v) => !isEmptyDecant(v)).map((v) => (
                          <div key={v.id} className={v.is_active ? "" : "text-muted line-through"}>
                            <b>{volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant)}</b> · {money(v.retail_price)} ·{" "}
                            <span className={v.stock <= 3 ? "font-semibold text-red-600" : ""}>
                              {v.stock} шт.
                            </span>
                          </div>
                        ))}
                        {emptyDecantsNote(p.variants) && (
                          <div className="text-muted">{emptyDecantsNote(p.variants)}</div>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <span className="self-center text-muted" aria-hidden="true">
                  ›
                </span>
              </Link>
              </div>
            ))}
          </div>

          {/* Desktop: the whole row opens the product. */}
          <div className="card hidden overflow-x-auto md:block">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-8">
                    <input
                      type="checkbox"
                      className="accent-gold"
                      checked={allOnPage}
                      onChange={(e) => pickPage(e.target.checked)}
                      aria-label="Выбрать все на странице"
                      title="Выбрать все на странице"
                    />
                  </th>
                  <th className="w-14">
                    <span className="sr-only">Фото</span>
                  </th>
                  <th>Товар</th>
                  <th>Раздел, тип / пол</th>
                  <th>Объёмы и цены (розн. / опт / кр. опт)</th>
                  <th>Себестоимость · наценка</th>
                  <th>Остаток</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((p) => (
                  <tr
                    key={p.id}
                    className="cursor-pointer hover:bg-cream"
                    onClick={() => router.push(`/admin/products/${p.id}`)}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="accent-gold"
                        checked={selected.has(p.id)}
                        onChange={(e) => toggle(p.id, e.target.checked)}
                        aria-label={`Выбрать «${p.name}»`}
                      />
                    </td>
                    <td>
                      <div className="h-10 w-10 overflow-hidden rounded-lg bg-white">
                        <ProductImage src={p.image_url ?? p.variants[0]?.photo_url} alt={p.name} seed={p.id} />
                      </div>
                    </td>
                    <td>
                      <div className="text-xs text-muted">{p.brand.name}</div>
                      <Link href={`/admin/products/${p.id}`} className="font-semibold text-ink hover:text-gold">
                        {p.name}
                      </Link>
                    </td>
                    <td className="text-xs">
                      <div className="font-medium">
                        {sectionOf(p) ?? <span className="text-amber-700">без раздела</span>}
                      </div>
                      {[p.type, p.gender && GENDER_LABELS[p.gender], p.category].filter(Boolean).join(" · ")}
                    </td>
                    <td className="text-xs">
                      {p.variants.length === 0 ? (
                        <span className="text-amber-700">нет вариантов</span>
                      ) : (
                        <>
                          {p.variants.filter((v) => !isEmptyDecant(v)).map((v) => (
                            <div key={v.id} className={v.is_active ? "" : "text-muted line-through"}>
                              <b>{volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant)}</b>: {money(v.retail_price)} /{" "}
                              {money(v.wholesale_price)} /{" "}
                              {money(v.bulk_price)}
                            </div>
                          ))}
                          {emptyDecantsNote(p.variants) && (
                            <div className="text-muted">{emptyDecantsNote(p.variants)}</div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="text-xs whitespace-nowrap">
                      {p.variants.filter((v) => !isEmptyDecant(v)).map((v) => (
                        <div key={v.id} className="text-muted">
                          <CostLine v={v} />
                        </div>
                      ))}
                    </td>
                    <td className="text-xs">
                      {p.variants.filter((v) => !isEmptyDecant(v)).map((v) => (
                        <div key={v.id} className={v.stock <= 3 ? "font-semibold text-red-600" : ""}>
                          {v.stock} шт.
                        </div>
                      ))}
                    </td>
                    <td>
                      <div className="flex flex-col items-start gap-1">
                        <span className={`chip ${p.is_active ? "text-emerald-800" : ""}`}>
                          {p.is_active ? "На сайте" : "Скрыт"}
                        </span>
                        {p.is_new && <span className="chip text-gold-dark">Выбор Kyko</span>}
                        <NotSold product={p} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {data && <Pagination
          page={page}
          total={data.total}
          pageSize={PAGE_SIZE}
          onChange={(p) => setFilters({ page: p })}
        />}
    </>
  );
}

/** Why customers can't buy a shown product («нет цены», «все объёмы скрыты»…); a hidden one
 * already says «Скрыт». */
function NotSold({ product }: { product: AdminProduct }) {
  const reason = product.not_sold_reason;
  if (!reason || !product.is_active) return null;
  return (
    <span className="chip border-amber-300 bg-amber-50 text-amber-800" title="Покупатели не видят этот товар">
      Не продаётся: {reason}
    </span>
  );
}

/** The rarely used filters, in a panel under a button, so the bar fits a phone. */
function MoreFilters({ count, children }: { count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        className={`btn btn-sm ${count ? "btn-primary" : "btn-outline"}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Ещё фильтры{count ? ` · ${count}` : ""}
      </button>
      {open && (
        <div className="card absolute right-0 z-30 mt-2 grid w-[min(20rem,calc(100vw-2rem))] gap-2 p-3 shadow-lg sm:left-0 sm:right-auto">
          {children}
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(false)}>
            Готово
          </button>
        </div>
      )}
    </div>
  );
}

/** What can be done to the ticked products at once (POST /admin/products/bulk). */
function BulkBar({
  ids,
  tree,
  onDone,
}: {
  ids: number[];
  tree: AdminCategory[];
  onDone: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (action: ProductsBulkAction, value?: string | number | boolean | null, target?: string | boolean | null) => {
    if (!confirm(bulkQuestion(action, ids.length, target))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<ProductsBulkResult>("/admin/products/bulk", { body: { ids, action, value } });
      const tail = r.not_sold ? ` · ${r.not_sold} всё ещё не продаётся (нет цены или объёмы скрыты)` : "";
      onDone(`Изменено товаров: ${r.updated}${tail}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="card sticky top-2 z-20 mb-4 flex flex-wrap items-center gap-2 border-gold p-3 text-sm"
      role="region"
      aria-label="Действия с выбранными"
    >
      <b>Выбрано: {ids.length}</b>
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => run("show", null)}>
        Показать на сайте
      </button>
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => run("hide", null)}>
        Скрыть
      </button>
      <select
        className="input w-auto"
        value=""
        disabled={busy}
        aria-label="Раздел для выбранных"
        onChange={(e) =>
          e.target.value && run("category", Number(e.target.value), fullName(tree, Number(e.target.value)))
        }
      >
        <option value="">Раздел…</option>
        {categoryOptions(tree).map((c) => (
          <option key={c.id} value={c.id}>
            {"\u00a0\u00a0\u00a0".repeat(c.depth)}
            {c.label.trim()}
          </option>
        ))}
      </select>
      <select
        className="input w-auto"
        value=""
        disabled={busy}
        aria-label="Пол для выбранных"
        onChange={(e) =>
          e.target.value &&
          run(
            "gender",
            e.target.value === "none" ? null : e.target.value,
            e.target.value === "none" ? null : GENDER_LABELS[e.target.value as Gender],
          )
        }
      >
        <option value="">Пол…</option>
        {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
          <option key={g} value={g}>
            {GENDER_LABELS[g]}
          </option>
        ))}
        <option value="none">Не указан</option>
      </select>
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => run("is_new", true, true)}>
        Выбор Kyko вкл
      </button>
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => run("is_new", false, false)}>
        Выбор Kyko выкл
      </button>
      {msg && <span className="text-red-700">{msg}</span>}
    </div>
  );
}

/**
 * The search box: typed text is only applied on «Найти». Keyed by the applied search.
 * «Камера» reads a barcode: the volume that carries it opens its summary (cost, prices, stock;
 * «Открыть карточку» from there). A code no volume carries is searched for: one product opens,
 * several are searched for, none is said on the camera screen, which stays open for the next try.
 */
function SearchForm({
  search,
  onSearch,
  onOpen,
}: {
  search: string;
  onSearch: (q: string) => void;
  onOpen: (href: string) => void;
}) {
  const [q, setQ] = useState(search);
  const [camera, setCamera] = useState(false);

  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    let hit: ScanHit;
    try {
      hit = await findScanned(code);
    } catch (e) {
      return { ok: false, title: e instanceof Error ? e.message : String(e) };
    }
    if (hit.kind === "none") return { ok: false, title: "Товар не найден", detail: `Штрихкод ${code}` };
    if (hit.kind === "variant") {
      onOpen(summaryHref(hit.productId, hit.variantId));
      return { ok: true, title: hit.title };
    }
    if (hit.kind === "product") {
      onOpen(`/admin/products/${hit.productId}`);
      return { ok: true, title: hit.title };
    }
    onSearch(code);
    return { ok: true, title: `Найдено товаров: ${hit.total}` };
  };

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearch(q.trim());
        }}
        className="flex flex-1 gap-2"
      >
        <input
          className="input min-w-48"
          type="search"
          aria-label="Поиск товара"
          placeholder="Название, бренд, артикул, штрихкод"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn btn-outline btn-sm">Найти</button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setCamera(true)}>
          Камера
        </button>
      </form>
      {camera && (
        <CameraScanner
          title="Найти товар"
          single
          onScan={findByCode}
          onClose={() => setCamera(false)}
        />
      )}
    </>
  );
}
