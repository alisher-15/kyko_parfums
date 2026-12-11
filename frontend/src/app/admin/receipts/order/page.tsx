"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Spinner } from "@/components/ui";
import { api, downloadFile } from "@/lib/api";
import { CURRENCY, money } from "@/lib/format";
import { orderItems, orderTotals, startPicks, type Picks } from "@/lib/supplier-order";
import type { Receipt, Supplier, SupplierOrder, SupplierOrderLine } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/**
 * «Заказ поставщику», opened from «Приёмка»: what to order now from one supplier — the minus
 * customers are owed and the volumes running low — as Excel or as a draft receipt. Nothing is
 * stored until «Создать приёмку».
 */
export default function SupplierOrderPage() {
  const suppliers = useApi<Supplier[]>("/admin/suppliers");
  const [chosen, setChosen] = useState<number | null>(null);
  const [target, setTarget] = useState("5");
  // The target as the order uses it: read after a pause in typing, as the app does («10» would
  // first load the order for 1).
  const [typed, setTyped] = useState(target);
  useEffect(() => {
    const timer = setTimeout(() => setTyped(target), 500);
    return () => clearTimeout(timer);
  }, [target]);
  // Whether the owner changed the shown order (a tick, a quantity, the invoice number).
  const [edited, setEdited] = useState(false);
  const supplierId = chosen ?? suppliers.data?.find((s) => s.is_main)?.id ?? suppliers.data?.[0]?.id ?? null;
  const t = clampTarget(typed);
  const order = useApi<SupplierOrder>(supplierId ? `/admin/supplier-orders/${supplierId}` : null, {
    query: { target: t },
  });
  const switchTo = (id: number) => {
    if (id === supplierId) return;
    const name = order.data?.supplier ?? "";
    if (edited && !confirm(`Правки в заказе «${name}» не сохранятся. Перейти к другому поставщику?`)) return;
    setEdited(false);
    setChosen(id);
  };

  return (
    <div className="space-y-5">
      <Link href="/admin/receipts" className="text-sm text-muted hover:text-ink">
        ← Приёмка
      </Link>
      <AdminHeader title="Заказ поставщику" />
      <p className="max-w-3xl text-sm text-muted">
        В заказ попадают товары в минусе (их заказали покупатели — заказ закрывает минус) и товары с остатком от 1
        до «Пополнять до» минус один (их заказ доводит до этого числа). Нулевой остаток не предлагается: большая
        часть каталога продаётся под заказ; скрытые с сайта товары не пополняются. То, что уже есть в черновиках
        приёмок, вычитается. Поставщик — как у себестоимости: основной, если у него есть цена, иначе самый дешёвый
        другой; товары без цены показаны в заказе основного. Ничего не сохраняется, пока вы не нажмёте «Создать
        приёмку».
      </p>
      {suppliers.error && <ErrorBox>{suppliers.error.message}</ErrorBox>}
      <div className="card flex flex-wrap items-end gap-4 p-4">
        <label className="block">
          <span className="label">Поставщик</span>
          <select
            className="input"
            aria-label="Поставщик"
            value={supplierId ?? ""}
            onChange={(e) => switchTo(Number(e.target.value))}
          >
            {suppliers.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.is_main ? " (основной)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="label">Пополнять до, шт.</span>
          <input
            className="input w-24"
            type="number"
            min={1}
            max={100}
            inputMode="numeric"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            onBlur={() => setTarget(String(clampTarget(target)))}
          />
        </label>
      </div>
      {order.error && <ErrorBox>{order.error.message}</ErrorBox>}
      {(!order.data || order.loading) && !order.error && <Spinner />}
      {order.data && !order.loading && (
        <OrderView
          key={`${order.data.supplier_id}-${order.data.target}`}
          order={order.data}
          onSupplier={switchTo}
          onEdited={() => setEdited(true)}
        />
      )}
    </div>
  );
}

function clampTarget(text: string): number {
  return Math.min(100, Math.max(1, Math.floor(Number(text)) || 5));
}

function OrderView({
  order,
  onSupplier,
  onEdited,
}: {
  order: SupplierOrder;
  onSupplier: (id: number) => void;
  onEdited: () => void;
}) {
  const router = useRouter();
  const [picks, setPicks] = useState<Picks>(() => startPicks(order));
  const [number, setNumberText] = useState("");
  const setNumber = (v: string) => {
    setNumberText(v);
    onEdited();
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = [...order.lines, ...order.no_price];
  const items = orderItems(picks, all);
  const totals = orderTotals(picks, all);

  const set = (id: number, change: Partial<Picks[number]>) => {
    setPicks((p) => ({ ...p, [id]: { ...p[id], ...change } }));
    onEdited();
  };

  const excel = () =>
    downloadFile(
      `/admin/supplier-orders/${order.supplier_id}/export?${new URLSearchParams({
        target: String(order.target),
        items: items.map((i) => `${i.variant_id}:${i.quantity}`).join(","),
      })}`,
      `заказ_${order.supplier}.xlsx`,
    ).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  const createReceipt = async () => {
    if (!confirm(`Создать черновик приёмки от «${order.supplier}»: ${totals.lines} поз., ${totals.quantity} шт.?`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Receipt>(`/admin/supplier-orders/${order.supplier_id}/receipt`, {
        body: { items, number: number.trim() || null },
      });
      router.push(`/admin/receipts/${r.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {order.elsewhere.length > 0 && (
        <p className="text-sm text-muted">
          {order.elsewhere.map((x, i) => (
            <span key={x.supplier_id}>
              {i > 0 && " · "}
              Ещё {x.lines} поз. — в заказе{" "}
              <button type="button" className="underline hover:text-ink" onClick={() => onSupplier(x.supplier_id)}>
                {x.supplier}
              </button>
            </span>
          ))}
        </p>
      )}
      <div className="card p-4">
        <h2 className="mb-3 font-serif text-2xl font-semibold">
          У {order.supplier}: {order.lines.length}
        </h2>
        {order.lines.length === 0 ? (
          <p className="py-4 text-sm text-muted">Сейчас у этого поставщика заказывать нечего.</p>
        ) : (
          <OrderTable lines={order.lines} picks={picks} onChange={set} />
        )}
      </div>
      {(order.no_price_elsewhere ?? 0) > 0 && order.main_supplier_id != null && (
        <p className="text-sm text-muted">
          Ещё {order.no_price_elsewhere} поз. без цены ни у одного поставщика — в заказе{" "}
          <button
            type="button"
            className="underline hover:text-ink"
            onClick={() => onSupplier(order.main_supplier_id as number)}
          >
            {order.main_supplier}
          </button>
        </p>
      )}
      {order.no_price.length > 0 && (
        <div className="card p-4">
          <h2 className="font-serif text-xl font-semibold">Нет цены ни у одного поставщика: {order.no_price.length}</h2>
          <p className="mb-3 text-xs text-muted">
            Их нет в прайсах. Отметьте, если заказываете их здесь: в приёмке цена возьмётся из прошлой приёмки или
            себестоимости.
          </p>
          <OrderTable lines={order.no_price} picks={picks} onChange={set} />
        </div>
      )}
      <div className="card space-y-3 p-4">
        <div className="text-sm">
          Выбрано: <b>{totals.lines} поз.</b> · {totals.quantity} шт. · по ценам поставщика{" "}
          <b>{money(totals.sum)}</b>
          {totals.unpriced > 0 && <span className="text-muted"> (без цены: {totals.unpriced} поз.)</span>}
        </div>
        <label className="block max-w-xs">
          <span className="label">№ накладной (если уже есть)</span>
          <input className="input" value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        {error && <ErrorBox>{error}</ErrorBox>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-outline" disabled={!items.length} onClick={() => void excel()}>
            Скачать Excel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !items.length}
            onClick={() => void createReceipt()}
          >
            Создать приёмку
          </button>
        </div>
      </div>
    </div>
  );
}

function OrderTable({
  lines,
  picks,
  onChange,
}: {
  lines: SupplierOrderLine[];
  picks: Picks;
  onChange: (id: number, change: { on?: boolean; quantity?: string }) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="table-base">
        <thead>
          <tr>
            <th className="w-8" />
            <th>Товар</th>
            <th className="text-right">Остаток</th>
            <th className="text-right">Заказать</th>
            <th className="text-right">Цена</th>
            <th className="text-right">Сумма</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const p = picks[l.variant_id];
            const qty = Number(p.quantity) || 0;
            return (
              <tr key={l.variant_id} className={p.on ? "" : "opacity-50"}>
                <td>
                  <input
                    type="checkbox"
                    className="accent-gold"
                    aria-label={`Заказать ${l.label}`}
                    checked={p.on}
                    onChange={(e) => onChange(l.variant_id, { on: e.target.checked })}
                  />
                </td>
                <td>
                  <Link href={`/admin/products/${l.product_id}`} className="font-medium hover:text-gold">
                    {l.label}
                  </Link>
                  <div className="text-xs text-muted">
                    {[l.line, l.sku, l.barcode].filter(Boolean).join(" · ")}
                  </div>
                  {(l.in_drafts ?? 0) > 0 && (
                    <div className="text-xs text-amber-700">уже в черновике приёмки: {l.in_drafts} шт.</div>
                  )}
                </td>
                <td className={`text-right tabular-nums ${l.stock < 0 ? "text-red-600" : ""}`}>{l.stock}</td>
                <td className="text-right">
                  <input
                    className="input w-20 px-2 py-1 text-right"
                    inputMode="numeric"
                    aria-label={`Количество ${l.label}`}
                    value={p.quantity}
                    disabled={!p.on}
                    onChange={(e) => onChange(l.variant_id, { quantity: e.target.value.replace(/\D/g, "") })}
                  />
                </td>
                <td className="text-right whitespace-nowrap tabular-nums">
                  {l.price === null ? "—" : money(l.price)}
                </td>
                <td className="text-right whitespace-nowrap tabular-nums">
                  {l.price === null || !p.on ? "—" : money(l.price * qty)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted">Цены — из прайса поставщика, {CURRENCY}.</p>
    </div>
  );
}
