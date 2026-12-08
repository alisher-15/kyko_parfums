"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { OrderHistory } from "@/components/OrderHistory";
import { OrderItemsTable } from "@/components/OrderItemsTable";
import { ErrorBox, Spinner, StatusBadge, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CONTACTS, whatsappLink } from "@/lib/contacts";
import { PAYMENT_LABELS, dateTime } from "@/lib/format";
import type { Order } from "@/lib/types";
import { useApi } from "@/lib/use-api";

/**
 * An order as its customer sees it: in the account, or by the link a guest gets after ordering
 * without an account (`/orders/{id}?key=…`; the key goes to the API in a header).
 */
export function CustomerOrder({
  id,
  created,
  guestKey,
}: {
  id: number;
  created: boolean;
  guestKey?: string;
}) {
  const path = guestKey === undefined ? `/orders/${id}` : `/orders/guest/${id}`;
  const headers = guestKey === undefined ? undefined : { "X-Order-Key": guestKey };
  const { data: order, error, reload } = useApi<Order>(path, { headers });
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { user } = useAuth();
  const router = useRouter();
  // A guest's order that has since joined the customer's account opens there.
  const joined = guestKey !== undefined && error?.status === 404 && !!user;
  useEffect(() => {
    if (joined) router.replace(`/account/orders/${id}`);
  }, [joined, id, router]);

  if (joined) return <Spinner />;
  if (error) return <ErrorBox>{error.status === 404 ? "Заказ не найден" : error.message}</ErrorBox>;
  if (!order) return <Spinner />;

  const cancel = async () => {
    if (!confirm("Отменить заказ?")) return;
    setBusy(true);
    try {
      await api(`${path}/cancel`, { method: "POST", headers });
      reload();
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {created && order.status === "new" && (
        <SuccessBox>
          Спасибо! Заказ № {order.id} создан
          {order.contact_email ? `, мы прислали его на ${order.contact_email}` : ""}.
          {guestKey !== undefined && (
            <>
              {" "}
              Заказ сохранён в этом браузере: он есть в «Мои заказы». Войдите или зарегистрируйтесь
              здесь же, и он перейдёт в ваш аккаунт.
            </>
          )}
        </SuccessBox>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          {guestKey === undefined ? (
            <Link href="/account/orders" className="text-sm text-muted hover:text-ink">
              ← Все заказы
            </Link>
          ) : (
            <Link href="/catalog" className="text-sm text-muted hover:text-ink">
              ← В каталог
            </Link>
          )}
          <h2 className="mt-1 font-serif text-3xl font-bold">
            {order.channel === "store" ? "Покупка" : "Заказ"} № {order.id}{" "}
            <StatusBadge status={order.status} />
          </h2>
          <div className="text-sm text-muted">от {dateTime(order.created_at)}</div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={whatsappLink(orderQuestion(order.id))}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-outline btn-sm"
          >
            Вопрос по заказу
          </a>
          {order.status === "new" && (
            // Secondary on purpose: a text link next to the question, not a red button.
            <button
              type="button"
              className="text-sm text-red-700 underline hover:text-red-900 disabled:opacity-50"
              onClick={cancel}
              disabled={busy}
            >
              Отменить заказ
            </button>
          )}
        </div>
      </div>
      {order.channel === "online" && order.status === "new" && <NextSteps />}
      {cancelError && <ErrorBox>{cancelError}</ErrorBox>}

      <OrderItemsTable order={order} />
      <OrderHistory order={order} />

      {order.channel === "store" ? (
        <div className="card p-5 text-sm">
          <div className="label">Покупка в магазине</div>
          <div>
            Оплата: {order.payment_method ? PAYMENT_LABELS[order.payment_method] : "—"}
          </div>
          {order.comment && <div className="mt-2 text-muted">«{order.comment}»</div>}
        </div>
      ) : (
        <div className="card grid gap-4 p-5 text-sm sm:grid-cols-2">
          <div>
            <div className="label">Получатель</div>
            <div>{order.contact_name}</div>
            <div>{order.contact_phone}</div>
            <div>{order.contact_email}</div>
          </div>
          <div>
            <div className="label">Доставка</div>
            <div>
              {order.delivery_city}, {order.delivery_address}
            </div>
            {order.comment && <div className="mt-2 text-muted">«{order.comment}»</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** The WhatsApp message about an order (the app's order screen sends the same). */
const orderQuestion = (id: number) => `Здравствуйте! Вопрос по заказу № ${id}`;

/**
 * «Что дальше» on a new online order: orders, payment and delivery are agreed in WhatsApp. The
 * hours are the ones on the contacts page; the app's order screen says the same.
 */
function NextSteps() {
  return (
    <section className="card p-5 text-sm" aria-labelledby="next-steps">
      <h3 id="next-steps" className="font-serif text-xl font-bold">
        Что дальше
      </h3>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        <li>
          Менеджер напишет вам в WhatsApp с номера {CONTACTS[0].label}. Отвечаем ежедневно с 10:00
          до 22:00.
        </li>
        <li>Подтвердит наличие, доставку и оплату (при получении или переводом).</li>
        <li>Статус заказа будет меняться на этой странице.</li>
      </ol>
    </section>
  );
}
