"use client";

import { useEffect, useRef, useState } from "react";
import { VariantPicker } from "@/components/admin/VariantPicker";
import { ErrorBox, QuantityInput } from "@/components/ui";
import { api, newNonce, requestKey } from "@/lib/api";
import { PAYMENT_LABELS, money, itemLabel } from "@/lib/format";
import { MAX_LINE_QTY, pickVolume } from "@/lib/order-edit";
import type { AdminOrder, PaymentMethod, VariantSearchItem } from "@/lib/types";

const PAYMENTS: PaymentMethod[] = ["cash", "card", "transfer", "other"];

function useSubmit(onDone: (o: AdminOrder) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (path: string, init: { method?: string; body: unknown }) => {
    setBusy(true);
    setError(null);
    try {
      onDone(await api<AdminOrder>(path, init));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** A volume added to the order in the edit panel, before it is saved. */
interface Added {
  variant_id: number;
  item: VariantSearchItem;
  quantity: number;
}

interface EditBody {
  items: { order_item_id: number; quantity: number }[];
  add: { variant_id: number; quantity: number }[];
}

/**
 * The order as the edit would leave it, worked out by the server without saving
 * (`dry_run`): new lines' prices, units going into a backorder, the total. A refusal (a volume
 * no longer for sale) shows here before «Сохранить».
 */
function useEditPreview(orderId: number, body: EditBody | null) {
  // The answer and the edit it was worked out for: an older answer is never shown.
  const [result, setResult] = useState<{
    key: string;
    preview: AdminOrder | null;
    error: string | null;
  } | null>(null);
  const key = body ? JSON.stringify(body) : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const out = await api<AdminOrder>(`/admin/orders/${orderId}/items`, {
          method: "PATCH",
          body: { ...JSON.parse(key), dry_run: true },
        });
        if (live) setResult({ key, preview: out, error: null });
      } catch (e) {
        if (live) setResult({ key, preview: null, error: e instanceof Error ? e.message : String(e) });
      }
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [orderId, key]);
  const current = key && result?.key === key ? result : null;
  return { preview: current?.preview ?? null, error: current?.error ?? null };
}

/** «по 12 000 ₸ · 1 шт. под заказ» for a line of the preview. */
function previewNote(line: AdminOrder["items"][number] | undefined, price: boolean) {
  if (!line) return null;
  const parts = [];
  if (price) parts.push(`по ${money(line.price_applied)}`);
  if ((line.backordered ?? 0) > 0) parts.push(`${line.backordered} шт. уйдёт под заказ`);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * A. Before the order is shipped: lower or raise quantities, remove lines, change a line's
 * volume and add volumes found like at the till. One line per volume (lib/order-edit.ts): a
 * volume the order holds gets the units on its line. The server prices new lines for the order's
 * buyer as of now (backend services/orders.edit_items) and shows them before saving.
 */
export function EditItemsPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: (o: AdminOrder) => void;
  onClose: () => void;
}) {
  const active = order.items.filter((i) => i.quantity > 0);
  const [qty, setQty] = useState<Record<number, number>>(
    Object.fromEntries(active.map((i) => [i.id, i.quantity])),
  );
  const [added, setAdded] = useState<Added[]>([]);
  const [adding, setAdding] = useState(false);
  // The line whose volume is being changed: its picker is open.
  const [swapping, setSwapping] = useState<number | null>(null);
  // What the last pick did when it went onto a line already there.
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const { busy, error, run } = useSubmit(onDone);

  const kept = active.reduce((s, i) => s + i.price_applied * (qty[i.id] ?? i.quantity), 0);
  const changed = active.filter((i) => qty[i.id] !== i.quantity);
  const allRemoved = active.every((i) => qty[i.id] === 0) && added.length === 0;
  const body: EditBody | null =
    (changed.length === 0 && added.length === 0) || allRemoved
      ? null
      : {
          items: changed.map((i) => ({ order_item_id: i.id, quantity: qty[i.id] })),
          add: added.map((a) => ({ variant_id: a.variant_id, quantity: a.quantity })),
        };
  const { preview, error: refused } = useEditPreview(order.id, body);
  const previewLine = (id: number) => preview?.items.find((x) => x.id === id);
  const previewOf = (variantId: number) =>
    preview?.items.find((x) => x.variant_id === variantId && x.quantity > 0);

  const pick = (item: VariantSearchItem, quantity: number, from?: number) => {
    const name = itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant);
    const r = pickVolume(active, qty, added, { variant_id: item.variant_id, item, quantity }, from);
    if (r.how === "same") return;
    setQty(r.qty);
    setAdded(r.added);
    setNotice(
      r.how === "line"
        ? `${name} уже есть в заказе — количество в его строке теперь ${r.quantity} шт.`
        : r.how === "restored"
          ? `${name} возвращён в заказ (${r.quantity} шт.) по прежней цене`
          : r.how === "added"
            ? `${name} уже добавлен — теперь ${r.quantity} шт.`
            : null,
    );
  };

  return (
    <div className="card space-y-4 border-amber-300 p-4">
      <div>
        <div className="font-semibold">Изменить состав заказа</div>
        <p className="text-sm text-muted">
          Количество можно уменьшить или увеличить, позицию — убрать или заменить другим объёмом,
          можно добавить товар. Добавленное получает цену покупателя на сегодня (его уровень цен и
          действующие акции), лишние штуки позиции — её цену в заказе. Чего нет на складе, уйдёт
          под заказ. Снятый товар вернётся на склад. Покупатель увидит изменения в своём заказе.
        </p>
      </div>
      <ul className="divide-y divide-line">
        {active.map((i) => {
          const removed = qty[i.id] === 0;
          const raised = qty[i.id] > i.quantity;
          const stock = i.variant_id !== null ? order.variant_stock[i.variant_id] : undefined;
          const note = raised ? previewNote(previewLine(i.id), false) : null;
          return (
            <li key={i.id} className="py-2">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-muted">{i.brand_name}</div>
                  <div className={`font-semibold ${removed ? "text-muted line-through" : ""}`}>
                    {itemLabel(i.product_name, i.volume_ml, i.is_tester, i.option, i.is_decant)}
                  </div>
                  <div className="text-xs text-muted">
                    {money(i.price_applied)} × {i.quantity}
                    {raised && stock !== undefined && ` · на складе ${Math.max(stock, 0)} шт.`}
                    {note && <span className="text-amber-700"> · {note}</span>}
                  </div>
                </div>
                {removed ? (
                  // Taken out: «Вернуть» brings back the quantity it had.
                  <span className="text-sm text-muted" aria-label="Количество">
                    0 шт.
                  </span>
                ) : (
                  <QuantityInput
                    value={qty[i.id]}
                    // A volume gone from the catalog can only be cut.
                    max={i.variant_id === null ? i.quantity : MAX_LINE_QTY}
                    onChange={(v) => setQty({ ...qty, [i.id]: v })}
                  />
                )}
                {i.variant_id !== null && !removed && (
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => setSwapping(swapping === i.id ? null : i.id)}
                  >
                    Другой объём
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-sm ${removed ? "btn-outline" : "btn-danger"}`}
                  onClick={() => setQty({ ...qty, [i.id]: removed ? i.quantity : 0 })}
                >
                  {removed ? "Вернуть" : "Убрать"}
                </button>
              </div>
              {swapping === i.id && (
                <div className="mt-2 rounded-lg bg-cream p-2">
                  <div className="mb-1 text-xs text-muted">
                    Выберите объём вместо этого: позиция уберётся, выбранный добавится ({qty[i.id]} шт.;
                    если он уже есть в заказе — к его строке)
                  </div>
                  <VariantPicker
                    autoFocus
                    initialQuery={i.product_name}
                    onPick={(item) => {
                      pick(item, qty[i.id], i.id);
                      setSwapping(null);
                    }}
                  />
                </div>
              )}
            </li>
          );
        })}
        {added.map((a) => {
          const note = previewNote(previewOf(a.variant_id), true);
          return (
            <li key={a.variant_id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs text-muted">{a.item.brand_name}</div>
                <div className="font-semibold">
                  {itemLabel(
                    a.item.product_name,
                    a.item.volume_ml,
                    a.item.is_tester,
                    a.item.option,
                    a.item.is_decant,
                  )}{" "}
                  <span className="chip ml-1 border-gold text-gold">новая</span>
                </div>
                <div className="text-xs text-muted">
                  на складе {Math.max(a.item.stock, 0)} шт. ·{" "}
                  {note ? <span className="text-amber-700">{note}</span> : "цена по уровню покупателя"}
                </div>
              </div>
              <QuantityInput
                value={a.quantity}
                max={MAX_LINE_QTY}
                onChange={(v) =>
                  setAdded(added.map((x) => (x === a ? { ...x, quantity: v } : x)))
                }
              />
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setAdded(added.filter((x) => x !== a))}
              >
                Убрать
              </button>
            </li>
          );
        })}
      </ul>
      {notice && (
        <p className="text-sm text-amber-700" role="status">
          {notice}
        </p>
      )}
      {adding ? (
        <div>
          <span className="label">Добавить товар</span>
          <VariantPicker
            autoFocus
            placeholder="Название, бренд, артикул или штрихкод"
            onPick={(item) => {
              pick(item, 1);
              setAdding(false);
            }}
          />
          {added.length === 0 && (
            <button
              type="button"
              className="btn btn-outline btn-sm mt-2"
              onClick={() => setAdding(false)}
            >
              Не добавлять
            </button>
          )}
        </div>
      ) : (
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setAdding(true)}>
          + Добавить товар
        </button>
      )}
      <label className="block">
        <span className="label">Причина (увидит покупатель)</span>
        <input
          className="input"
          placeholder="Нет в наличии, клиент передумал…"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm">
          Новая сумма: <b>{money(preview ? preview.total_amount : kept)}</b>
          {!preview && added.length > 0 && <span> + новые позиции</span>}
          <span className="text-muted"> (было {money(order.total_amount)})</span>
        </span>
        <div className="flex gap-2">
          <button className="btn btn-outline btn-sm" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn btn-primary btn-sm"
            disabled={busy || body === null}
            onClick={() =>
              body &&
              run(`/admin/orders/${order.id}/items`, {
                method: "PATCH",
                body: { ...body, reason: reason || null },
              })
            }
          >
            Сохранить изменения
          </button>
        </div>
      </div>
      {allRemoved && (
        <p className="text-sm text-red-600">
          Чтобы убрать всё, отмените заказ целиком кнопкой «Отменён».
        </p>
      )}
      {refused && !error && <p className="text-sm text-red-600">Не сохранится: {refused}</p>}
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

/** B. After the goods were handed over: partial or full return. */
export function ReturnPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: (o: AdminOrder) => void;
  onClose: () => void;
}) {
  const returnable = order.items.filter((i) => i.quantity - i.returned_quantity > 0);
  const [qty, setQtyState] = useState<Record<number, number>>(
    Object.fromEntries(returnable.map((i) => [i.id, 0])),
  );
  const [restock, setRestock] = useState<Record<number, boolean>>(
    Object.fromEntries(returnable.map((i) => [i.id, true])),
  );
  const [method, setMethod] = useState<PaymentMethod>(order.payment_method ?? "cash");
  const [reason, setReason] = useState("");
  // Money leaves the drawer and the return can't be undone: asked once more before it goes.
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useSubmit(onDone);
  // This panel's attempt: a retry of the same return (a lost answer, a double press) sends the
  // same key and the server records it once (`request_key`).
  const nonce = useRef(newNonce());
  // Other quantities, another sum: the question asked about the old one is closed (and with
  // nothing left to return it would wait, hidden, to come back with the next unit).
  const setQty = (next: Record<number, number>) => {
    setQtyState(next);
    setConfirming(false);
  };

  const chosen = returnable.filter((i) => qty[i.id] > 0);
  const refund = chosen.reduce((s, i) => s + i.price_applied * qty[i.id], 0);
  const body = {
    items: chosen.map((i) => ({
      order_item_id: i.id,
      quantity: qty[i.id],
      restock: restock[i.id],
    })),
    refund_method: method,
    reason: reason || null,
  };

  return (
    <div className="card space-y-4 border-red-200 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-semibold">Оформить возврат</div>
          <p className="text-sm text-muted">
            Укажите, что вернули. Деньги возвращаются по цене, за которую товар был куплен (с учётом
            скидки).
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() =>
            setQty(Object.fromEntries(returnable.map((i) => [i.id, i.quantity - i.returned_quantity])))
          }
        >
          Вернуть всё
        </button>
      </div>
      <ul className="divide-y divide-line">
        {returnable.map((i) => {
          const left = i.quantity - i.returned_quantity;
          return (
            <li key={i.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-xs text-muted">{i.brand_name}</div>
                <div className="font-semibold">
                  {itemLabel(i.product_name, i.volume_ml, i.is_tester, i.option, i.is_decant)}
                </div>
                <div className="text-xs text-muted">
                  {money(i.price_applied)} за шт. · можно вернуть {left} шт.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="h-8 w-8 rounded-full border border-line"
                  disabled={qty[i.id] <= 0}
                  onClick={() => setQty({ ...qty, [i.id]: qty[i.id] - 1 })}
                  aria-label="Меньше"
                >
                  −
                </button>
                <span className="w-6 text-center tabular-nums">{qty[i.id]}</span>
                <button
                  type="button"
                  className="h-8 w-8 rounded-full border border-line"
                  disabled={qty[i.id] >= left}
                  onClick={() => setQty({ ...qty, [i.id]: qty[i.id] + 1 })}
                  aria-label="Больше"
                >
                  +
                </button>
              </div>
              {qty[i.id] > 0 && (
                <div className="flex w-full gap-1.5 sm:w-auto">
                  <button
                    type="button"
                    aria-pressed={restock[i.id]}
                    onClick={() => setRestock({ ...restock, [i.id]: true })}
                    className={`rounded-full border px-3 py-1 text-xs ${
                      restock[i.id] ? "border-ink bg-ink text-white" : "border-line bg-white"
                    }`}
                  >
                    На склад
                  </button>
                  <button
                    type="button"
                    aria-pressed={!restock[i.id]}
                    onClick={() => setRestock({ ...restock, [i.id]: false })}
                    className={`rounded-full border px-3 py-1 text-xs ${
                      !restock[i.id] ? "border-red-600 bg-red-600 text-white" : "border-line bg-white"
                    }`}
                  >
                    Брак — списать
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div>
        <span className="label">Как вернули деньги</span>
        <div className="flex flex-wrap gap-1.5">
          {PAYMENTS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={method === p}
              onClick={() => setMethod(p)}
              className={`rounded-full border px-3 py-1.5 text-sm ${
                method === p ? "border-ink bg-ink text-white" : "border-line bg-white"
              }`}
            >
              {PAYMENT_LABELS[p]}
            </button>
          ))}
        </div>
      </div>
      <label className="block">
        <span className="label">Причина</span>
        <input
          className="input"
          placeholder="Не подошёл аромат, брак, повреждена упаковка…"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm">
          К возврату: <b>{money(refund)}</b>
        </span>
        <div className="flex gap-2">
          <button className="btn btn-outline btn-sm" onClick={onClose}>
            Отмена
          </button>
          <button
            className="btn btn-danger btn-sm"
            disabled={busy || chosen.length === 0 || confirming}
            onClick={() => setConfirming(true)}
          >
            Оформить возврат
          </button>
        </div>
      </div>
      {confirming && chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm">
          <span className="flex-1">
            Вернуть покупателю <b>{money(refund)}</b> ({PAYMENT_LABELS[method].toLowerCase()}) за{" "}
            {chosen.reduce((n, i) => n + qty[i.id], 0)} шт.? Отменить возврат потом нельзя.
          </span>
          <button
            className="btn btn-danger btn-sm"
            disabled={busy}
            onClick={() =>
              run(`/admin/orders/${order.id}/returns`, {
                body: { ...body, request_key: requestKey(nonce.current, body) },
              })
            }
          >
            Да, оформить возврат
          </button>
          <button className="btn btn-outline btn-sm" disabled={busy} onClick={() => setConfirming(false)}>
            Нет
          </button>
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}
