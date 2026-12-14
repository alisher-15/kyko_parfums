"use client";

import Link from "next/link";
import { useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { EditItemsPanel, ReturnPanel } from "@/components/admin/OrderActions";
import { PickingPanel } from "@/components/admin/PickingPanel";
import { OrderHistory } from "@/components/OrderHistory";
import { OrderItemsTable } from "@/components/OrderItemsTable";
import { ErrorBox, Spinner, StatusBadge, SuccessBox } from "@/components/ui";
import { ApiError, api, downloadFile } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  CHANNEL_LABELS,
  PAYMENT_LABELS,
  ROLE_LABELS,
  STATUS_LABELS,
  TAKEN_VIA_LABELS,
  dateTime,
  money,
} from "@/lib/format";
import type { AdminOrder, OrderStatus, PaymentMethod } from "@/lib/types";
import { customerChat, orderMessages, phoneDigits } from "@/lib/order-messages";
import { useOrdersListHref } from "@/lib/orders-list";
import { may } from "@/lib/staff";
import { useApi } from "@/lib/use-api";

const PAYMENTS: PaymentMethod[] = ["cash", "card", "transfer", "other"];

// Mirrors backend TRANSITIONS (app/services/orders.py).
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  new: ["processing", "shipped", "cancelled"],
  processing: ["new", "shipped", "cancelled"],
  shipped: ["processing", "delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};

function nextStatuses(order: AdminOrder): OrderStatus[] {
  return NEXT[order.status];
}

export function OrderAdmin({ id }: { id: number }) {
  const { data: order, error, reload } = useApi<AdminOrder>(`/admin/orders/${id}`);
  const [note, setNote] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  // «Доставлен» is final (the server never moves an order out of it): asked once more.
  const [confirmDeliver, setConfirmDeliver] = useState(false);
  const [panel, setPanel] = useState<"edit" | "return" | "pick" | "contacts" | null>(null);
  const listHref = useOrdersListHref();
  const role = useAuth().user?.role;
  // Money changes hands (returns, payments, the fiscal check): the owner's and the cashiers'.
  const till = may(role, "till");

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!order) return <Spinner />;

  const isStore = order.channel === "store";
  const open = order.status === "new" || order.status === "processing";
  const backordered = open && order.items.some((i) => (i.backordered ?? 0) > 0 && i.quantity > 0);

  const patch = async (body: Record<string, unknown>, okText: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await api(`/admin/orders/${id}`, { method: "PATCH", body });
      setMsg({ ok: true, text: okText });
      reload();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const changeStatus = (s: OrderStatus) => {
    // Another status chosen: a confirm panel left open would ask about the old choice.
    setConfirmDeliver(false);
    setConfirmCancel(false);
    if (s === "cancelled") {
      setConfirmCancel(true);
      return;
    }
    if (s === "delivered") {
      setConfirmDeliver(true);
      return;
    }
    patch({ status: s }, `Статус изменён: ${STATUS_LABELS[s]}`);
  };

  const canEdit = order.status === "new" || order.status === "processing";
  const canPick = !isStore && canEdit;
  // A paid order's lines stay as paid (the payment and «Итоги смены» hold its sum then): the
  // server refuses the edit until the owner takes the mark back.
  const paidLocked = canEdit && !!order.paid_at;
  const canReturn = till && order.status === "delivered" && !order.fully_returned;
  const panelDone = (text: string) => () => {
    setPanel(null);
    setMsg({ ok: true, text });
    reload();
  };

  return (
    <div className="space-y-6">
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← Все заказы
      </Link>
      <AdminHeader
        title={
          <>
            {isStore ? "Продажа" : "Заказ"} № {order.id} <StatusBadge status={order.status} />
          </>
        }
        actions={
          <>
            <span className={`chip ${isStore ? "border-gold text-gold" : ""}`}>
              {order.taken_via ? TAKEN_VIA_LABELS[order.taken_via] : CHANNEL_LABELS[order.channel]}
              {order.payment_method ? ` · ${PAYMENT_LABELS[order.payment_method]}` : ""}
            </span>
            {!isStore && order.paid_at && <span className="chip border-emerald-600 text-emerald-700">Оплачен</span>}
            <button
              className="btn btn-outline btn-sm"
              onClick={() =>
                downloadFile(
                  `/admin/orders/${order.id}/invoice.xlsx`,
                  `nakladnaya_${order.id}.xlsx`,
                ).catch((err: unknown) =>
                  setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) }),
                )
              }
            >
              Накладная Excel
            </button>
            <Link
              href={`/admin/orders/${order.id}/invoice`}
              target="_blank"
              className="btn btn-outline btn-sm"
            >
              Накладная PDF / печать
            </Link>
          </>
        }
      />
      <div className="card flex flex-wrap items-center gap-2 p-4">
        <span className="mr-2 text-sm text-muted">
          {isStore && order.status === "delivered" ? "Товар выдан покупателю." : "Сменить статус:"}
        </span>
        {nextStatuses(order).length === 0 && (
          <span className="text-sm">Заказ в финальном статусе</span>
        )}
        {nextStatuses(order).map((s) => (
          <button
            key={s}
            disabled={busy}
            onClick={() => changeStatus(s)}
            className={`btn btn-sm ${s === "cancelled" ? "btn-danger" : "btn-outline"}`}
          >
            {STATUS_LABELS[s]}
          </button>
        ))}
        <span className="flex-1" />
        {canPick && (
          <button className="btn btn-primary btn-sm" onClick={() => setPanel("pick")}>
            Собрать заказ
          </button>
        )}
        {canEdit && !paidLocked && (
          <button className="btn btn-gold btn-sm" onClick={() => setPanel("edit")}>
            Изменить состав
          </button>
        )}
        {paidLocked && (
          <span className="text-xs text-muted">
            Заказ оплачен — состав не меняется, пока владелец не снимет отметку об оплате
          </span>
        )}
        {canReturn && (
          <button className="btn btn-danger btn-sm" onClick={() => setPanel("return")}>
            Оформить возврат
          </button>
        )}
        {order.fully_returned && <span className="chip text-red-600">Возвращён полностью</span>}
      </div>
      {panel === "pick" && (
        <PickingPanel
          order={order}
          canShip={nextStatuses(order).includes("shipped")}
          onShip={() => {
            setPanel(null);
            patch({ status: "shipped" }, `Заказ собран. Статус изменён: ${STATUS_LABELS.shipped}`);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "edit" && !paidLocked && (
        <EditItemsPanel
          order={order}
          onDone={panelDone("Состав заказа изменён")}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "contacts" && (
        <ContactsPanel
          order={order}
          onDone={panelDone("Данные покупателя сохранены")}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === "return" && (
        <ReturnPanel
          order={order}
          onDone={panelDone("Возврат оформлен")}
          onClose={() => setPanel(null)}
        />
      )}
      {confirmCancel && (
        <div className="card flex flex-wrap items-center gap-3 border-red-200 bg-red-50 p-4 text-sm">
          <span className="flex-1">Отменить заказ? Товары вернутся на склад.</span>
          <button
            className="btn btn-danger btn-sm"
            disabled={busy}
            onClick={() => {
              setConfirmCancel(false);
              patch({ status: "cancelled" }, "Заказ отменён");
            }}
          >
            Да, отменить
          </button>
          <button className="btn btn-outline btn-sm" onClick={() => setConfirmCancel(false)}>
            Нет
          </button>
        </div>
      )}
      {confirmDeliver && (
        <div className="card flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 p-4 text-sm">
          <span className="flex-1">
            Отметить заказ доставленным? Это нельзя отменить: статус больше не изменится, останутся
            только возвраты.
          </span>
          <button
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              setConfirmDeliver(false);
              patch({ status: "delivered" }, `Статус изменён: ${STATUS_LABELS.delivered}`);
            }}
          >
            Да, доставлен
          </button>
          <button className="btn btn-outline btn-sm" onClick={() => setConfirmDeliver(false)}>
            Нет
          </button>
        </div>
      )}
      {msg && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}

      {backordered && (
        <div className="card border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <div className="font-semibold">Часть товара под заказ</div>
          <p className="mt-1">
            При оформлении этого не было на складе. Закажите у поставщика (обычно 1–2 дня) и
            проведите приёмку, или уберите недостающее через «Изменить состав»: товар вернётся на
            склад, покупатель увидит изменение в истории заказа.
          </p>
        </div>
      )}
      {!isStore && (
        <PaymentCard order={order} till={till} owner={role === "admin"} onChanged={(text) => {
          setMsg({ ok: true, text });
          reload();
        }} onStale={(text) => {
          // The order changed meanwhile (marked by a lost answer's request, or by someone else):
          // what it is now is shown, not an error.
          setMsg({ ok: true, text: `Заказ обновлён: ${text}` });
          reload();
        }} />
      )}
      <OrderItemsTable order={order} admin variantStock={order.variant_stock} />
      <OrderHistory order={order} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card p-5 text-sm">
          <div className="label">Покупатель</div>
          {order.contact_name || order.contact_phone || order.contact_email ? (
            <>
              {order.contact_name && <div className="font-semibold">{order.contact_name}</div>}
              {order.contact_phone && <div>{order.contact_phone}</div>}
              {order.contact_email && <div>{order.contact_email}</div>}
              <ReachCustomer order={order} />
            </>
          ) : (
            <div className="text-muted">Анонимный покупатель</div>
          )}
          {order.channel === "online" && !order.user_email && (
            <div className="mt-2 text-xs text-muted">Без регистрации · розничные цены</div>
          )}
          {order.status !== "cancelled" && (
            <button
              type="button"
              className="btn btn-outline btn-sm mt-2"
              onClick={() => setPanel("contacts")}
            >
              {!isStore && (order.status === "new" || order.status === "processing")
                ? "Изменить имя, телефон и адрес"
                : "Изменить имя и телефон"}
            </button>
          )}
          {order.user_email && (
            <>
              <div className="mt-2 text-xs text-muted">
                Аккаунт: {order.user_email} · {ROLE_LABELS[order.customer_role]} на момент заказа
              </div>
              <Link
                href={`/admin/users?q=${encodeURIComponent(order.user_email)}`}
                className="text-xs text-gold"
              >
                Открыть пользователя
              </Link>
            </>
          )}
        </div>
        <div className="card p-5 text-sm">
          <div className="label">{isStore ? "Продажа" : "Доставка"}</div>
          {isStore ? (
            <>
              <div>Продано в магазине</div>
              {order.created_by_email && (
                <div className="text-muted">Провёл: {order.created_by_email}</div>
              )}
              <FiscalReceipt
                order={order}
                editable={till}
                onSaved={(text) => {
                  setMsg({ ok: true, text });
                  reload();
                }}
              />
            </>
          ) : (
            <>
              <div>{order.delivery_city}</div>
              <div>{order.delivery_address}</div>
            </>
          )}
          {order.taken_via && order.created_by_email && (
            <div className="mt-2 text-muted">
              Принят: {TAKEN_VIA_LABELS[order.taken_via]} · оформил {order.created_by_email}
            </div>
          )}
          {order.comment && <div className="mt-2 text-muted">Комментарий: «{order.comment}»</div>}
          <div className="mt-2 text-xs text-muted">
            Создан {dateTime(order.created_at)} · обновлён {dateTime(order.updated_at)}
          </div>
        </div>
        <div className="card p-5 text-sm">
          <div className="label">Заметка менеджера</div>
          <textarea
            aria-label="Заметка менеджера" className="input min-h-24"
            value={note ?? order.admin_note ?? ""}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            className="btn btn-outline btn-sm mt-2"
            disabled={busy || note === null}
            onClick={() => patch({ admin_note: note || null }, "Заметка сохранена")}
          >
            Сохранить заметку
          </button>
        </div>
      </div>
    </div>
  );
}

/** The local date and time for a datetime-local input («2026-12-13T14:05»). */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * The payment of an order not sold at the till (a site order, one taken in WhatsApp): marked by
 * the owner or a cashier with the method, the time and the fiscal check's number, and counted in
 * «Итоги смены» on that day; only the owner takes a mark back (POST / DELETE …/payment).
 */
function PaymentCard({
  order,
  till,
  owner,
  onChanged,
  onStale,
}: {
  order: AdminOrder;
  till: boolean;
  owner: boolean;
  onChanged: (text: string) => void;
  /** A 409: the order is no longer as this card shows it (already marked, unmarked, cancelled). */
  onStale: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [method, setMethod] = useState<PaymentMethod>("transfer");
  const [when, setWhen] = useState("");
  const [fiscal, setFiscal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (init: { method: string; body?: unknown }, text: string) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/orders/${order.id}/payment`, init);
      setOpen(false);
      setConfirmUndo(false);
      onChanged(text);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // E.g. «Оплата этого заказа уже отмечена» after a retry whose first answer was lost.
        setOpen(false);
        setConfirmUndo(false);
        onStale(err.message);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  };

  if (order.paid_at) {
    const changed = order.paid_amount != null && order.paid_amount !== order.total_amount;
    return (
      <div className="card space-y-2 border-emerald-200 bg-emerald-50 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1">
            <b>Оплачено {money(order.paid_amount ?? order.total_amount)}</b>
            {order.payment_method ? ` · ${PAYMENT_LABELS[order.payment_method]}` : ""} ·{" "}
            {dateTime(order.paid_at)}
            {order.paid_by_email ? ` · отметил ${order.paid_by_email}` : ""}
          </span>
          {owner && !confirmUndo && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setConfirmUndo(true)}>
              Снять отметку
            </button>
          )}
        </div>
        <FiscalReceipt order={order} editable={till} onSaved={onChanged} />
        {changed && (
          <p className="text-amber-800">
            Сумма заказа изменилась после оплаты: теперь {money(order.total_amount)}. Разницу
            нужно доплатить или вернуть покупателю.
          </p>
        )}
        {confirmUndo && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex-1">
              Снять отметку об оплате? Оплата уйдёт из итогов смены за {dateTime(order.paid_at)}.
            </span>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={() => send({ method: "DELETE" }, "Отметка об оплате снята")}
            >
              Да, снять
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setConfirmUndo(false)}>
              Нет
            </button>
          </div>
        )}
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    );
  }
  if (order.status === "cancelled") return null;
  return (
    <div className="card space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 text-muted">
          Оплата не отмечена. Отметьте, когда покупатель заплатил: оплата попадёт в итоги смены.
        </span>
        {till && !open && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setWhen(localInput(new Date()));
              setOpen(true);
            }}
          >
            Отметить оплату
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-3">
          <div>
            <span className="label">Как оплатили · {money(order.total_amount)}</span>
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
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label">Когда оплатили</span>
              <input
                type="datetime-local"
                className="input"
                value={when}
                max={localInput(new Date())}
                onChange={(e) => setWhen(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="label">№ фискального чека (необязательно)</span>
              <input
                className="input"
                maxLength={64}
                value={fiscal}
                onChange={(e) => setFiscal(e.target.value)}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || !when}
              onClick={() =>
                send(
                  {
                    method: "POST",
                    body: {
                      method,
                      paid_at: new Date(when).toISOString(),
                      fiscal_receipt: fiscal.trim() || null,
                    },
                  },
                  `Оплата отмечена: ${PAYMENT_LABELS[method]}`,
                )
              }
            >
              Оплата получена
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(false)}>
              Отмена
            </button>
          </div>
        </div>
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

/** The number of the cash register's fiscal check (a note, no register link): shown, and typed,
 * fixed or cleared (an empty field saved) by the owner or a cashier (PATCH fiscal_receipt). */
function FiscalReceipt({
  order,
  editable,
  onSaved,
}: {
  order: AdminOrder;
  editable: boolean;
  onSaved: (text: string) => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!editable) {
    return order.fiscal_receipt ? <div>Фискальный чек № {order.fiscal_receipt}</div> : null;
  }
  const text = value ?? order.fiscal_receipt ?? "";
  const unchanged = text.trim() === (order.fiscal_receipt ?? "");
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // An empty number clears the one saved (typed on the wrong order, say).
      const cleared = !text.trim();
      await api(`/admin/orders/${order.id}`, { method: "PATCH", body: { fiscal_receipt: text.trim() } });
      setValue(null);
      onSaved(cleared ? "Номер чека убран" : "Номер чека сохранён");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2">
      <label className="block">
        <span className="label">№ фискального чека</span>
        <span className="flex gap-2">
          <input
            className="input py-1"
            maxLength={64}
            value={text}
            onChange={(e) => setValue(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy || value === null || unchanged}
            onClick={save}
          >
            Сохранить
          </button>
        </span>
      </label>
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

/** The buyer's name, phone and (until the parcel leaves) the delivery address, as the manager
 * fixes them; the change goes to the order's history. */
function ContactsPanel({
  order,
  onDone,
  onClose,
}: {
  order: AdminOrder;
  onDone: () => void;
  onClose: () => void;
}) {
  const address = order.channel === "online" && (order.status === "new" || order.status === "processing");
  const [form, setForm] = useState({
    contact_name: order.contact_name ?? "",
    contact_phone: order.contact_phone ?? "",
    delivery_city: order.delivery_city ?? "",
    delivery_address: order.delivery_address ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [key]: e.target.value });

  // Only what was changed goes (as in the app): a blank field stays as it was on the server.
  const body: Record<string, string> = {};
  const keys: (keyof typeof form)[] = address
    ? ["contact_name", "contact_phone", "delivery_city", "delivery_address"]
    : ["contact_name", "contact_phone"];
  for (const k of keys) {
    const v = form[k].trim();
    if (v && v !== (order[k] ?? "").trim()) body[k] = v;
  }

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/orders/${order.id}`, { method: "PATCH", body });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card space-y-3 border-amber-300 p-4">
      <div className="font-semibold">Данные покупателя</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="label">Имя</span>
          <input className="input" value={form.contact_name} onChange={set("contact_name")} />
        </label>
        <label className="block">
          <span className="label">Телефон</span>
          <input className="input" type="tel" value={form.contact_phone} onChange={set("contact_phone")} />
        </label>
        {address && (
          <>
            <label className="block">
              <span className="label">Город</span>
              <input className="input" value={form.delivery_city} onChange={set("delivery_city")} />
            </label>
            <label className="block">
              <span className="label">Адрес доставки</span>
              <input className="input" value={form.delivery_address} onChange={set("delivery_address")} />
            </label>
          </>
        )}
      </div>
      {!address && order.channel === "online" && (
        <p className="text-xs text-muted">Заказ уже отправлен — адрес доставки не меняется.</p>
      )}
      <p className="text-xs text-muted">
        Пустое поле останется как было. Изменения попадут в историю заказа.
      </p>
      <div className="flex gap-2">
        <button
          className="btn btn-primary btn-sm"
          disabled={busy || Object.keys(body).length === 0}
          onClick={save}
        >
          Сохранить
        </button>
        <button className="btn btn-outline btn-sm" onClick={onClose}>
          Отмена
        </button>
      </div>
      {error && <ErrorBox>{error}</ErrorBox>}
    </div>
  );
}

/** WhatsApp with a ready message for the order's moment, or a call: orders are agreed there. */
function ReachCustomer({ order }: { order: AdminOrder }) {
  const [open, setOpen] = useState(false);
  const digits = phoneDigits(order.contact_phone);
  if (!digits) return null;
  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-sm bg-[#0f7b3f] text-white hover:bg-[#0b6532]"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          WhatsApp
        </button>
        <a className="btn btn-outline btn-sm" href={`tel:+${digits}`}>
          Позвонить
        </a>
      </div>
      {open && (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {orderMessages(order).map((m) => (
            <li key={m.label}>
              <a
                href={customerChat(digits, m.text)}
                target="_blank"
                rel="noopener"
                className="block px-3 py-2 hover:bg-cream"
              >
                <span className="font-semibold">{m.label}</span>
                <span className="block truncate text-xs text-muted">{m.text}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
