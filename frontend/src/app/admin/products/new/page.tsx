"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ProductForm, likeForm } from "@/components/admin/ProductForm";
import { ErrorBox, Spinner } from "@/components/ui";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useProductsListHref } from "@/lib/products-list";
import type { AdminProduct } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function NewProductPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <NewProduct />
    </Suspense>
  );
}

/** /admin/products/new, or ?like=12 («Создать похожий»): the form starts with that product's
 * brand, section, type, gender, group, longevity, notes and description; `?name=` starts it with
 * that name («Завести товар» from «Искали, но не нашли»). */
function NewProduct() {
  const router = useRouter();
  const listHref = useProductsListHref();
  const params = useSearchParams();
  const like = params.get("like");
  const name = params.get("name")?.trim().slice(0, 255) ?? "";
  // «?like=abc»: not a product number; said, and the form starts empty.
  const likeId = like && /^\d+$/.test(like) ? like : null;
  const source = useApi<AdminProduct>(likeId ? `/admin/products/${likeId}` : null);
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  return (
    <>
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← К списку товаров
      </Link>
      <AdminHeader title={source.data ? `Похожий на «${source.data.brand.name} ${source.data.name}»` : "Новый товар"} />
      <p className="mb-4 text-sm text-muted">
        Первый объём с ценой можно задать сразу ниже; остальные объёмы — в карточке после создания.
      </p>
      {source.error && <ErrorBox>{source.error.message}</ErrorBox>}
      {like && !likeId && <ErrorBox>{`Нет товара «${like}» для «Создать похожий»: форма пустая`}</ErrorBox>}
      {likeId && !source.data && !source.error ? (
        <Spinner />
      ) : (
        <ProductForm
          key={source.data?.id ?? "new"}
          initial={
            source.data || name
              ? { ...(source.data ? likeForm(source.data) : {}), ...(name ? { name } : {}) }
              : undefined
          }
          onDirtyChange={setDirty}
          onSaved={(p) => {
            setDirty(false);
            router.replace(`/admin/products/${p.id}`);
          }}
        />
      )}
    </>
  );
}
