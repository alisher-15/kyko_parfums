"use client";

import Link from "next/link";
import { useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Spinner, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { categoryOptions } from "@/lib/categories";
import {
  DECANT_BULK_CHUNK,
  chunks,
  parseNumber,
  saveMultiplier,
  useStoredMultiplier,
} from "@/lib/decant-prices";
import { money } from "@/lib/format";
import { useProductsListHref } from "@/lib/products-list";
import type { AdminCategory, Brand, DecantBulkResult } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/**
 * «Цены распивов» for many perfumes: each product's decants priced from its largest priced bottle
 * (retail ÷ ml × multiplier, rounded up like the shop's prices). «Показать» asks the server for
 * the preview (nothing is written); the ticked rows are then priced in one go, and with
 * «Сразу показывать на сайте» ticked «На сайте» too.
 */
export function DecantPricesBulk() {
  const listHref = useProductsListHref();
  const brands = useApi<Brand[]>("/admin/brands");
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const [brandId, setBrandId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const storedMultiplier = useStoredMultiplier();
  const [typedMultiplier, setMultiplier] = useState<string | null>(null);
  const multiplier = typedMultiplier ?? storedMultiplier;
  const [show, setShow] = useState(true);
  const [preview, setPreview] = useState<DecantBulkResult | null>(null);
  // The multiplier the preview was made with: «Поставить цены» sends exactly it.
  const [previewMult, setPreviewMult] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const mult = parseNumber(multiplier);

  const check = async () => {
    if (!(mult > 0)) return;
    saveMultiplier(mult);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await api<DecantBulkResult>("/admin/products/decant-prices", {
        body: {
          multiplier: mult,
          brand_id: brandId ? Number(brandId) : null,
          category_id: categoryId ? Number(categoryId) : null,
          only_empty: onlyEmpty,
          dry_run: true,
        },
      });
      setPreview(r);
      setPreviewMult(mult);
      setSelected(new Set(r.rows.filter((row) => !row.problem).map((row) => row.product_id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!preview || previewMult === null || !selected.size) return;
    if (
      !confirm(
        `Поставить цены распивов (множитель ${previewMult}) у ${selected.size} товар(ов)${show ? " и показать их на сайте" : ""}?`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    let readyCount = 0;
    let changed = 0;
    try {
      // The server takes up to DECANT_BULK_CHUNK products a request: a bigger choice goes in parts.
      let shown = true;
      for (const part of chunks([...selected], DECANT_BULK_CHUNK)) {
        const r = await api<DecantBulkResult>("/admin/products/decant-prices", {
          body: { multiplier: previewMult, product_ids: part, show, dry_run: false },
        });
        readyCount += r.ready;
        changed += r.changed;
        shown = r.show_decants;
      }
      setDone(
        `Готово: товаров ${readyCount}, распивов изменено ${changed}.` +
          (shown ? "" : " Распивы выключены в «Настройках»: покупатели их пока не видят."),
      );
      setPreview(null);
      setSelected(new Set());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(changed || readyCount ? `Часть цен поставлена (товаров ${readyCount}), дальше ошибка: ${message}` : message);
    } finally {
      setBusy(false);
    }
  };

  const ready = preview?.rows.filter((row) => !row.problem) ?? [];
  const allTicked = ready.length > 0 && ready.every((row) => selected.has(row.product_id));
  const sizes = [...new Set(preview?.rows.flatMap((row) => row.decants.map((d) => d.volume_ml)) ?? [])].sort(
    (a, b) => a - b,
  );

  return (
    <div className="space-y-4">
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← К списку товаров
      </Link>
      <AdminHeader title="Цены распивов" />
      <p className="text-sm text-muted">
        Цена распива = розничная цена самого большого флакона на сайте ÷ его мл × множитель (₸ за мл — до целого
        вверх), округлённо вверх (до 10 ₸, от 5 000 ₸ — до 100 ₸). Сначала проверьте, потом отметьте товары и поставьте цены.
      </p>
      <div className="card flex flex-wrap items-end gap-3 p-3">
        <label className="space-y-1">
          <span className="text-xs text-muted">Бренд</span>
          <select className="input w-auto" value={brandId} onChange={(e) => setBrandId(e.target.value)} aria-label="Бренд">
            <option value="">Все бренды</option>
            {brands.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted">Раздел</span>
          <select
            className="input w-auto"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Раздел"
          >
            <option value="">Все разделы</option>
            {tree.data &&
              categoryOptions(tree.data).map((c) => (
                <option key={c.id} value={c.id}>
                  {"   ".repeat(c.depth)}
                  {c.label.trim()}
                </option>
              ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted">Множитель</span>
          <input
            className="input w-24"
            inputMode="decimal"
            value={multiplier}
            onChange={(e) => {
              setMultiplier(e.target.value);
              // A preview made with another multiplier is no longer what would be written.
              setPreview(null);
              setPreviewMult(null);
              setSelected(new Set());
            }}
            aria-label="Множитель"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" className="accent-gold" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} />
          Только без цен распивов
        </label>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !(mult > 0)} onClick={() => void check()}>
          Проверить
        </button>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}
      {done && <SuccessBox>{done}</SuccessBox>}
      {busy && !preview && <Spinner />}
      {preview && (
        <>
          <div className="card flex flex-wrap items-center gap-3 p-3 text-sm">
            <span>
              Товаров: <b>{preview.rows.length}</b> · можно оценить: <b>{ready.length}</b> · отмечено:{" "}
              <b>{selected.size}</b>
            </span>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="accent-gold" checked={show} onChange={(e) => setShow(e.target.checked)} />
              Сразу показывать на сайте
            </label>
            <button
              type="button"
              className="btn btn-gold btn-sm"
              disabled={busy || !selected.size}
              onClick={() => void apply()}
            >
              Поставить цены ({selected.size})
            </button>
            {!preview.show_decants && (
              <span className="text-amber-800">Распивы выключены в «Настройках»: покупатели их не видят.</span>
            )}
          </div>
          <div className="card overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th className="w-8">
                    <input
                      type="checkbox"
                      className="accent-gold"
                      checked={allTicked}
                      aria-label="Отметить все"
                      onChange={(e) =>
                        setSelected(e.target.checked ? new Set(ready.map((row) => row.product_id)) : new Set())
                      }
                    />
                  </th>
                  <th>Товар</th>
                  <th>Флакон · ₸/мл</th>
                  {sizes.map((ml) => (
                    <th key={ml}>{ml} мл</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.product_id} className={row.problem ? "text-muted" : ""}>
                    <td>
                      <input
                        type="checkbox"
                        className="accent-gold"
                        disabled={!!row.problem}
                        checked={selected.has(row.product_id)}
                        aria-label={`Отметить ${row.brand} ${row.name}`}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(row.product_id);
                          else next.delete(row.product_id);
                          setSelected(next);
                        }}
                      />
                    </td>
                    <td>
                      <div className="text-xs text-muted">{row.brand}</div>
                      <Link href={`/admin/products/${row.product_id}`} className="font-semibold hover:text-gold">
                        {row.name}
                      </Link>
                    </td>
                    <td className="text-xs whitespace-nowrap">
                      {row.problem ? (
                        <span className="text-amber-800">{row.problem}</span>
                      ) : (
                        <>
                          {row.bottle_ml} мл · {money(row.bottle_price)}
                          <div className="text-muted">{money(row.per_ml)} за мл</div>
                        </>
                      )}
                    </td>
                    {sizes.map((ml) => {
                      const d = row.decants.find((x) => x.volume_ml === ml);
                      return (
                        <td key={ml} className="text-xs whitespace-nowrap">
                          {d ? (
                            <>
                              <b>{d.price === null ? "—" : money(d.price)}</b>
                              {d.current > 0 && d.current !== d.price && (
                                <div className="text-muted">сейчас {money(d.current)}</div>
                              )}
                            </>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
