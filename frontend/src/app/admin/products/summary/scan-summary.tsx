"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { CameraScanner } from "@/components/admin/CameraScanner";
import type { ScanResult } from "@/components/admin/ScanResultCard";
import { ErrorBox, ProductImage, Spinner } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { money, volumeLabel } from "@/lib/format";
import { useProductsListHref } from "@/lib/products-list";
import { normalizeScan } from "@/lib/scan-code";
import { findScanned, markupOf, markupText, otherVariants, summaryHref } from "@/lib/scan-summary";
import type { AdminProduct, AdminVariant, Receipt, ReceiptBrief, VariantSupplierPrice } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/**
 * What a barcode scanned in «Товары» opens: the one volume that carries it at a glance (cost,
 * the three prices with their markups, stock, the suppliers' prices, SKU and barcodes), the
 * product's other volumes and decants, and the way into the full card. «Сканировать ещё» reads
 * the next code here. The app's admin/products/summary screen is the same.
 */
export function ScanSummary() {
  const params = useSearchParams();
  const router = useRouter();
  const productId = Number(params.get("product"));
  const variantId = Number(params.get("variant"));
  const listHref = useProductsListHref();
  const { data: product, error, reload } = useApi<AdminProduct>(
    productId > 0 ? `/admin/products/${productId}` : null,
  );
  const { data: prices } = useApi<VariantSupplierPrice[]>(
    productId > 0 ? `/admin/products/${productId}/supplier-prices` : null,
  );
  const [camera, setCamera] = useState(false);

  /** The next code: its volume's summary replaces this one; anything else as in «Товары». */
  const findByCode = async (raw: string): Promise<ScanResult> => {
    const code = normalizeScan(raw);
    try {
      const hit = await findScanned(code);
      if (hit.kind === "none") return { ok: false, title: "Товар не найден", detail: `Штрихкод ${code}` };
      if (hit.kind === "many") {
        return {
          ok: false,
          title: `Штрихкод есть у нескольких товаров: ${hit.total}`,
          detail: "Найдите их поиском в «Товарах»",
        };
      }
      setCamera(false);
      router.replace(
        hit.kind === "variant" ? summaryHref(hit.productId, hit.variantId) : `/admin/products/${hit.productId}`,
      );
      return { ok: true, title: hit.title };
    } catch (e) {
      return { ok: false, title: e instanceof Error ? e.message : String(e) };
    }
  };

  if (!(productId > 0)) return <ErrorBox>Товар не указан</ErrorBox>;
  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  // useApi keeps the previous product while the next one loads: never show it under the new id.
  if (!product || product.id !== productId) return <Spinner />;
  const p = product;
  const v = p.variants.find((x) => x.id === variantId);
  const others = v ? otherVariants(p, v) : [];
  const supplierPrices = (prices ?? []).filter((x) => x.variant_id === variantId);

  return (
    <div className="space-y-6">
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← К списку товаров
      </Link>
      <AdminHeader
        title="Сводка по товару"
        actions={
          <>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setCamera(true)}>
              Сканировать ещё
            </button>
            <Link href={`/admin/products/${p.id}`} className="btn btn-primary btn-sm">
              Открыть карточку
            </Link>
          </>
        }
      />

      <div className="card flex gap-4 p-4">
        <div className="h-28 w-28 shrink-0 overflow-hidden rounded-lg bg-white">
          <ProductImage src={v?.photo_url ?? p.image_url} alt={p.name} seed={p.id} sizes="112px" />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="text-sm text-muted">{p.brand.name}</div>
          <h2 className="font-serif text-2xl font-bold" data-testid="summary-title">
            {p.name}
            {p.type ? ` · ${p.type}` : ""}
          </h2>
          {v && (
            <div className="text-lg font-bold" data-testid="summary-volume">
              {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant) || "Без объёма"}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {v && !v.is_active && <span className="chip">Объём скрыт</span>}
            {!p.is_active && <span className="chip">Товар скрыт</span>}
            {v && v.stock < 0 && <span className="chip text-amber-700">Под заказ</span>}
          </div>
        </div>
      </div>

      {!v ? (
        <ErrorBox>Этого объёма у товара больше нет.</ErrorBox>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <QuickEdit key={`${v.id}-${v.retail_price}-${v.is_active}`} variant={v} onSaved={reload} />
          <Section title="Цены">
            <Row label="Себестоимость" strong tone={v.cost_price === null ? "warn" : undefined}>
              {v.cost_price === null ? "—" : money(v.cost_price)}
            </Row>
            <PriceRow label="Розница" price={v.retail_price} cost={v.cost_price} />
            <PriceRow label="Опт" price={v.wholesale_price} cost={v.cost_price} />
            <PriceRow label="Крупный опт" price={v.bulk_price} cost={v.cost_price} />
            {v.cost_price === null && (
              <p className="text-sm text-muted">Себестоимости нет: она придёт с прайсом поставщика или приёмкой.</p>
            )}
          </Section>

          <Section title="Наличие">
            <Row label="Остаток" strong tone={v.stock < 0 ? "warn" : v.stock === 0 ? "danger" : undefined}>
              {v.stock < 0 ? `${v.stock} шт. (должны покупателям)` : `${v.stock} шт.`}
            </Row>
            <Row label="На сайте">{v.is_active && p.is_active && v.retail_price > 0 ? "Да" : "Нет"}</Row>
          </Section>

          {supplierPrices.length > 0 && (
            <Section title="Поставщики">
              {supplierPrices.map((s) => (
                <Row key={s.supplier_id} label={s.is_main ? `${s.supplier} (основной)` : s.supplier}>
                  {money(s.price)}
                  {!s.latest && <span className="block text-xs font-normal text-muted">нет в последнем прайсе</span>}
                </Row>
              ))}
            </Section>
          )}

          <Section title="Коды">
            <Row label="Артикул">{v.sku || "—"}</Row>
            <Row label="Штрихкод">{v.barcodes.length ? v.barcodes.join(", ") : "—"}</Row>
          </Section>

          {others.length > 0 && (
            <Section title="Другие объёмы">
              {others.map((o) => (
                <Link
                  key={o.id}
                  href={summaryHref(p.id, o.id)}
                  replace
                  className="flex items-center justify-between gap-3 border-t border-line py-2 first:border-t-0 hover:bg-cream"
                >
                  <span>
                    <b>{volumeLabel(o.volume_ml, o.is_tester, o.option, o.is_decant) || "Без объёма"}</b>
                    {!o.is_active ? <span className="text-muted"> · скрыт</span> : null}
                    <span className="block text-xs text-muted">
                      {money(o.retail_price)}
                      {o.wholesale_price !== null ? ` · опт ${money(o.wholesale_price)}` : ""}
                      {o.cost_price !== null ? ` · себест. ${money(o.cost_price)}` : ""}
                    </span>
                  </span>
                  <span className={o.stock < 0 ? "text-amber-700" : ""}>{o.stock} шт.</span>
                </Link>
              ))}
            </Section>
          )}
        </div>
      )}

      {camera && (
        <CameraScanner title="Сводка по товару" single onScan={findByCode} onClose={() => setCamera(false)} />
      )}
    </div>
  );
}

/**
 * The scanned volume's retail price and «На сайте» edited in place, and the two ways on from a
 * scan: «В чек» opens the till with this volume in the receipt, «В приёмку» adds it to the newest
 * draft receipt (or a new one) and opens that receipt.
 */
function QuickEdit({ variant: v, onSaved }: { variant: AdminVariant; onSaved: () => void }) {
  const router = useRouter();
  const [retail, setRetail] = useState(v.retail_price > 0 ? String(v.retail_price) : "");
  const [active, setActive] = useState(v.is_active);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const price = Number(retail.replace(/\s/g, "").replace(",", "."));
  const priceChanged = retail.trim() !== "" && price !== v.retail_price;
  const dirty = priceChanged || active !== v.is_active;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (priceChanged && !(price > 0)) throw new Error("Цена должна быть больше нуля");
      await api(`/admin/variants/${v.id}`, {
        method: "PATCH",
        body: { ...(priceChanged ? { retail_price: price } : {}), is_active: active },
      });
      onSaved();
    });

  // The newest draft receipt, named on the button, is the one the line goes to (none: a new one).
  const drafts = useApi<ReceiptBrief[]>("/admin/receipts", { query: { status: "draft", limit: 1 } });
  const draft = drafts.data?.[0];
  const toReceipt = () =>
    run(async () => {
      const id = draft?.id ?? (await api<Receipt>("/admin/receipts", { body: {} })).id;
      await api<Receipt>(`/admin/receipts/${id}/lines`, { body: { variant_id: v.id, quantity: 1 } });
      router.push(`/admin/receipts/${id}`);
    });

  return (
    <section className="card space-y-3 p-4 md:col-span-2" aria-label="Быстрая правка">
      <div className="flex flex-wrap items-end gap-3">
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Розница, ₸</span>
          <input
            className="input w-36"
            inputMode="decimal"
            value={retail}
            onChange={(e) => setRetail(e.target.value)}
            aria-label="Розничная цена объёма"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          На сайте
        </label>
        <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || busy} onClick={save}>
          Сохранить
        </button>
        <span className="flex-1" />
        <Link href={`/admin/pos?variant=${v.id}`} className="btn btn-outline btn-sm">
          В чек
        </Link>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={busy || drafts.loading}
          onClick={toReceipt}
          title={draft ? "Добавить строку в последний черновик приёмки" : "Начать новую приёмку с этим объёмом"}
        >
          {draft ? `В приёмку №${draft.id}${draft.supplier ? ` · ${draft.supplier}` : ""}` : "В новую приёмку"}
        </button>
      </div>
      {active && !(v.retail_price > 0) && !priceChanged && (
        <p className="text-xs text-amber-700">Без розничной цены объём на сайте не покажется.</p>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card space-y-2 p-4" aria-label={title}>
      <h3 className="font-serif text-xl font-bold">{title}</h3>
      {children}
    </section>
  );
}

function Row({
  label,
  strong,
  tone,
  children,
}: {
  label: string;
  strong?: boolean;
  tone?: "warn" | "danger";
  children: ReactNode;
}) {
  const color = tone === "warn" ? "text-amber-700" : tone === "danger" ? "text-red-600" : "";
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted">{label}</span>
      <span className={`text-right ${strong ? "font-bold" : ""} ${color}`}>{children}</span>
    </div>
  );
}

function PriceRow({ label, price, cost }: { label: string; price: number | null; cost: number | null }) {
  const markup = markupOf(price, cost);
  return (
    <Row label={label} strong tone={markup !== null && markup < 0 ? "danger" : undefined}>
      {price === null || !(price > 0) ? (
        "—"
      ) : (
        <>
          {money(price)}
          {markup !== null && <span className="ml-2 text-xs font-normal">{markupText(markup)}</span>}
        </>
      )}
    </Row>
  );
}
