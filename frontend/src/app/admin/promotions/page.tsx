"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { Empty, ErrorBox, ProductImage, Spinner } from "@/components/ui";
import { PROMOTION_STATUS_LABELS, dayMonth, percentOff, plural } from "@/lib/format";
import { api } from "@/lib/api";
import type { Promotion, PromotionBrief, PromotionStatus } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const STATUS_COLORS: Record<PromotionStatus, string> = {
  running: "text-emerald-700",
  scheduled: "text-sky-700",
  ended: "text-muted",
  off: "text-muted",
};

function period(p: PromotionBrief): string {
  if (p.starts_on && p.ends_on) return `${dayMonth(p.starts_on)} — ${dayMonth(p.ends_on)}`;
  if (p.starts_on) return `с ${dayMonth(p.starts_on)}`;
  if (p.ends_on) return `до ${dayMonth(p.ends_on)}`;
  return "без срока";
}

function scope(p: PromotionBrief): string {
  if (
    p.discount_percent === null &&
    !p.all_products &&
    !p.brands_count &&
    !p.products_count &&
    !p.categories_count
  ) {
    return "только баннер";
  }
  if (p.all_products) return "весь каталог";
  const parts = [];
  if (p.brands_count) parts.push(`${p.brands_count} ${plural(p.brands_count, "бренд", "бренда", "брендов")}`);
  if (p.categories_count) {
    parts.push(`${p.categories_count} ${plural(p.categories_count, "раздел", "раздела", "разделов")}`);
  }
  if (p.products_count) {
    parts.push(`${p.products_count} ${plural(p.products_count, "товар", "товара", "товаров")}`);
  }
  return parts.join(", ");
}

export default function PromotionsPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<PromotionBrief[]>("/admin/promotions");
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const run = async (id: number, action: () => Promise<void>) => {
    setBusy(id);
    setMsg(null);
    try {
      await action();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (p: PromotionBrief) => {
    // Switching a discount on changes prices for buyers at once: ask first. Off is one tap.
    if (
      !p.is_active &&
      p.discount_percent !== null &&
      !confirm(
        `Включить акцию «${p.title}»: ${percentOff(p.discount_percent)} — ${scope(p)}? ` +
          "Цены на сайте, в приложении и на кассе изменятся сразу (в дни акции).",
      )
    ) {
      return;
    }
    return run(p.id, async () => {
      await api(`/admin/promotions/${p.id}`, { method: "PATCH", body: { is_active: !p.is_active } });
      reload();
    });
  };
  const duplicate = (p: PromotionBrief) =>
    run(p.id, async () => {
      const copy = await api<Promotion>(`/admin/promotions/${p.id}/duplicate`, { method: "POST" });
      router.push(`/admin/promotions/${copy.id}`);
    });
  return (
    <div className="max-w-5xl">
      <AdminHeader
        title="Акции"
        actions={
          <>
            {/* «Баннеры и сторис» is not in the menu: it is made for promotions. */}
            <Link href="/admin/creatives" className="btn btn-outline btn-sm">
              Баннеры и сторис
            </Link>
            <Link href="/admin/promotions/new" className="btn btn-primary btn-sm">
              + Новая акция
            </Link>
          </>
        }
      />
      <p className="mb-4 text-sm text-muted">
        Идущие акции показываются баннерами на главной: баннер ведёт к товарам акции. Все товары со
        скидкой собраны в каталоге фильтром «Акции». Цена по акции сама применяется в корзине и на
        кассе и сама перестаёт действовать после последнего дня. «Дублировать» создаёт выключенную
        копию — поправьте даты и включите.
      </p>
      {(msg || error) && <ErrorBox>{msg ?? error?.message}</ErrorBox>}
      {!data && !error && <Spinner />}
      {data && data.length === 0 && (
        <Empty title="Акций пока нет">
          <Link href="/admin/promotions/new" className="btn btn-primary mt-2">
            Создать первую акцию
          </Link>
        </Empty>
      )}
      <div className="space-y-3">
        {data?.map((p) => (
          <div key={p.id} className="card flex flex-wrap items-center gap-4 p-3 hover:border-gold">
            <Link href={`/admin/promotions/${p.id}`} className="flex min-w-0 flex-1 items-center gap-4">
              <div className="h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-ink">
                {p.image_url && <ProductImage src={p.image_url} alt="" seed={p.id} />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{p.title}</div>
                <div className="text-sm text-muted">
                  {p.discount_percent !== null ? percentOff(p.discount_percent) : "без скидки"} ·{" "}
                  {period(p)} · {scope(p)}
                </div>
              </div>
              <span className={`chip shrink-0 ${STATUS_COLORS[p.status]}`}>
                {PROMOTION_STATUS_LABELS[p.status]}
              </span>
            </Link>
            <div className="flex shrink-0 items-center gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  role="switch"
                  className="accent-gold"
                  aria-label={`Включена: ${p.title}`}
                  checked={p.is_active}
                  disabled={busy === p.id}
                  onChange={() => void toggle(p)}
                />
                Вкл.
              </label>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={busy === p.id}
                onClick={() => void duplicate(p)}
              >
                Дублировать
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
