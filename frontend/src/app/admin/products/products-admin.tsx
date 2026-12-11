"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { BrandFilter } from "@/components/admin/BrandFilter";
import { CameraScanner } from "@/components/admin/CameraScanner";
import type { ScanResult } from "@/components/admin/ScanResultCard";
import { ErrorBox, Pagination, ProductImage, Spinner } from "@/components/ui";
import { downloadFile } from "@/lib/api";
import { GENDER_LABELS, emptyDecantsNote, isEmptyDecant, money, volumeLabel } from "@/lib/format";
import { PRODUCTS_LIST, rememberProductsList } from "@/lib/products-list";
import { normalizeScan } from "@/lib/scan-code";
import { findScanned, summaryHref, type ScanHit } from "@/lib/scan-summary";
import { fullName, sectionChoices } from "@/lib/categories";
import type { AdminCategory, AdminProduct, Brand, Page } from "@/lib/types";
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
  | "page";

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
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  // «Ещё фильтры»: how many of the folded ones are set; a set one opens the fold (a link from the
  // overview, the list come back to), and it stays open after it is cleared.
  const moreSet = [active, priceCheck, stockState, noCost, noVariants, onlyNew, noPhoto, noBarcode].filter(
    Boolean,
  ).length;
  const [moreOpen, setMoreOpen] = useState(moreSet > 0);
  if (moreSet > 0 && !moreOpen) setMoreOpen(true);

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
  const { data, error, loading } = useApi<Page<AdminProduct>>("/admin/products", {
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
      page,
      page_size: PAGE_SIZE,
    },
  });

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
        {/* The rarer filters, folded; open while one of them is set. */}
        <details
          className="w-full"
          open={moreOpen}
          onToggle={(e) => setMoreOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer text-sm text-muted select-none hover:text-ink">
            Ещё фильтры{moreSet > 0 ? ` · ${moreSet}` : ""}
          </summary>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <select
              className="input w-auto"
              value={active}
              onChange={(e) => setFilters({ is_active: e.target.value })}
              aria-label="На сайте"
            >
              <option value="">На сайте и скрытые</option>
              <option value="true">На сайте</option>
              <option value="false">Скрытые</option>
            </select>
            <select
              className="input w-auto"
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
              className="input w-auto"
              value={stockState}
              onChange={(e) => setFilters({ stock_state: e.target.value, backordered: "" })}
              aria-label="Остаток"
            >
              <option value="">Остаток: любой</option>
              <option value="few">Мало (1–5 шт.)</option>
              <option value="out">Нет в наличии</option>
              <option value="minus">Нужно заказать (в минусе)</option>
            </select>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={noCost}
                onChange={(e) => setFilters({ no_cost: e.target.checked })}
              />
              Без себестоимости
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={noVariants}
                onChange={(e) => setFilters({ no_variants: e.target.checked })}
              />
              Без цен/объёмов
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={onlyNew}
                onChange={(e) => setFilters({ is_new: e.target.checked })}
              />
              Выбор Kyko
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={noPhoto}
                onChange={(e) => setFilters({ no_photo: e.target.checked })}
              />
              Без фото
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={noBarcode}
                onChange={(e) => setFilters({ no_barcode: e.target.checked })}
              />
              Без штрихкода
            </label>
          </div>
        </details>
      </div>

      {exportError && <ErrorBox>{exportError}</ErrorBox>}
      {error && <ErrorBox>{error.message}</ErrorBox>}
      {loading && !data && <Spinner />}
      {data && (
        <div className={loading ? "opacity-60" : ""}>
          {/* Phones: each product is one big tappable card. */}
          <div className="space-y-3 md:hidden">
            {data.items.map((p) => (
              <Link
                key={p.id}
                href={`/admin/products/${p.id}`}
                className="card flex gap-3 p-3 active:bg-cream"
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
            ))}
          </div>

          {/* Desktop: the whole row opens the product. */}
          <div className="card hidden overflow-x-auto md:block">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-14">
                    <span className="sr-only">Фото</span>
                  </th>
                  <th>Товар</th>
                  <th>Раздел, тип / пол</th>
                  <th>Объёмы и цены (розн. / опт / кр. опт)</th>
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
