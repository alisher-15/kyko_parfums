"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { PriceHistory } from "@/components/admin/PriceHistory";
import { ProductForm } from "@/components/admin/ProductForm";
import { ProductSuggestion } from "@/components/admin/ProductSuggestion";
import { StockHistory } from "@/components/admin/StockHistory";
import { VariantsEditor } from "@/components/admin/VariantsEditor";
import { ErrorBox, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { LEAVE_QUESTION, useLeaveGuard } from "@/lib/leave-guard";
import { useProductsListHref } from "@/lib/products-list";
import type { AdminProduct } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export function ProductEdit({ id }: { id: number }) {
  const router = useRouter();
  const { data: product, error, reload } = useApi<AdminProduct>(`/admin/products/${id}`);
  // Back to the list as it was: the same search, filters and page.
  const listHref = useProductsListHref();
  // The server's refusal (a product with history is hidden, not deleted), shown on the page.
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showing, setShowing] = useState(false);
  const [showError, setShowError] = useState<string | null>(null);
  // Unsaved edits of the form and of the volumes: leaving the page asks first.
  const [formDirty, setFormDirty] = useState(false);
  const [volumesDirty, setVolumesDirty] = useState(0);
  const onVolumesDirty = useCallback((n: number) => setVolumesDirty(n), []);
  useLeaveGuard(formDirty || volumesDirty > 0);
  // A suggestion written into the card remounts the form once the reload has brought the product
  // back (its updated_at moved), so the form shows and saves the new photo, notes and description.
  const [formVersion, setFormVersion] = useState(0);
  const [remountAfter, setRemountAfter] = useState<string | null>(null);

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!product) return <Spinner />;
  if (remountAfter !== null && product.updated_at !== remountAfter) {
    setRemountAfter(null);
    setFormVersion((v) => v + 1);
    setFormDirty(false);
  }

  const remove = async () => {
    if (
      !confirm(
        `Удалить «${product.name}» со всеми объёмами насовсем? Удалить можно только товар без остатков ` +
          "и без истории (продаж, приёмок, пересчётов, движений склада). " +
          "Товар с историей скрывают: отключите «Показывать на сайте».",
      )
    )
      return;
    if ((formDirty || volumesDirty > 0) && !confirm(LEAVE_QUESTION)) return;
    setDeleteError(null);
    setDeleting(true);
    try {
      await api(`/admin/products/${id}`, { method: "DELETE" });
      router.replace(listHref);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  // A new product starts hidden: say so on its page until it is shown (critic B1).
  const show = async () => {
    setShowError(null);
    setShowing(true);
    try {
      await api(`/admin/products/${id}`, { method: "PATCH", body: { is_active: true } });
      reload();
    } catch (err) {
      setShowError(err instanceof Error ? err.message : String(err));
    } finally {
      setShowing(false);
    }
  };
  const priced = product.variants.some((v) => v.is_active && Number(v.retail_price) > 0);

  return (
    <div className="space-y-6">
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← К списку товаров
      </Link>
      <AdminHeader
        title={
          <>
            <span className="text-muted">{product.brand.name}</span> {product.name}
          </>
        }
        actions={
          <>
            <Link
              href={`/admin/products/new?like=${product.id}`}
              className="btn btn-outline btn-sm"
              title="Новый товар с тем же брендом, разделом, типом, полом, нотами и описанием"
            >
              Создать похожий
            </Link>
            {product.is_active && (
              <Link href={`/products/${product.id}`} className="btn btn-outline btn-sm" target="_blank">
                Открыть на сайте
              </Link>
            )}
            <button className="btn btn-danger btn-sm" onClick={remove} disabled={deleting}>
              Удалить товар
            </button>
          </>
        }
      />
      {deleteError && <ErrorBox>{deleteError}</ErrorBox>}
      {!product.is_active && (
        <div
          className="card flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
          data-testid="product-hidden"
        >
          <div className="min-w-0 flex-1">
            <b>Товар скрыт с сайта</b> — покупатели его не видят.{" "}
            {priced
              ? "Когда карточка готова, покажите его."
              : "Сначала задайте цену хотя бы одному объёму и отметьте у него «Показывать на сайте»."}
          </div>
          <button className="btn btn-primary btn-sm" onClick={show} disabled={showing}>
            Показать на сайте
          </button>
          {showError && (
            <div className="w-full">
              <ErrorBox>{showError}</ErrorBox>
            </div>
          )}
        </div>
      )}
      {/* Keyed by id, not by updated_at: a reload after saving keeps «Сохранено» and unsaved edits. */}
      {product.not_sold_reason && product.is_active && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          Покупатели не видят этот товар: {product.not_sold_reason}.
        </div>
      )}
      <ProductForm
        key={`${product.id}-${formVersion}`}
        product={product}
        onSaved={reload}
        onDirtyChange={setFormDirty}
      />
      <ProductSuggestion
        product={product}
        beforeApply={() =>
          !formDirty ||
          confirm("В форме товара есть несохранённые правки. Записать подсказку? Правки формы пропадут.")
        }
        onApplied={() => {
          setRemountAfter(product.updated_at);
          reload();
        }}
      />
      <VariantsEditor
        productId={product.id}
        kind={product.kind}
        variants={product.variants}
        onChanged={reload}
        onDirtyChange={onVolumesDirty}
      />
      <StockHistory
        productId={product.id}
        version={product.variants.map((v) => `${v.id}:${v.stock}`).join(",")}
      />
      <PriceHistory
        productId={product.id}
        version={product.variants
          .map((v) => [v.id, v.cost_price, v.retail_price, v.wholesale_price, v.bulk_price].join(":"))
          .join(",")}
      />
    </div>
  );
}
