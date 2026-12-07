"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { PriceHistory } from "@/components/admin/PriceHistory";
import { ProductForm } from "@/components/admin/ProductForm";
import { StockHistory } from "@/components/admin/StockHistory";
import { VariantsEditor } from "@/components/admin/VariantsEditor";
import { ErrorBox, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { useProductsListHref } from "@/lib/products-list";
import type { AdminProduct } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export function ProductEdit({ id }: { id: number }) {
  const router = useRouter();
  const { data: product, error, reload } = useApi<AdminProduct>(`/admin/products/${id}`);
  // Back to the list as it was: the same search, filters and page.
  const listHref = useProductsListHref();

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!product) return <Spinner />;

  const remove = async () => {
    if (!confirm(`Удалить «${product.name}» со всеми объёмами? История заказов сохранится.`)) return;
    try {
      await api(`/admin/products/${id}`, { method: "DELETE" });
      router.replace(listHref);
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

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
            {product.is_active && (
              <Link href={`/products/${product.id}`} className="btn btn-outline btn-sm" target="_blank">
                Открыть на сайте
              </Link>
            )}
            <button className="btn btn-danger btn-sm" onClick={remove}>
              Удалить товар
            </button>
          </>
        }
      />
      {/* Keyed by id, not by updated_at: a reload after saving keeps «Сохранено» and unsaved edits. */}
      <ProductForm key={product.id} product={product} onSaved={reload} />
      <VariantsEditor productId={product.id} kind={product.kind} variants={product.variants} onChanged={reload} />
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
