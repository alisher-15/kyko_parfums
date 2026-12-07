"use client";

import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";
import { Empty, StatusBadge } from "@/components/ui";
import { dateTime, money } from "@/lib/format";
import { savedGuestOrders } from "@/lib/guest-orders";
import type { Order } from "@/lib/types";
import { useApi } from "@/lib/use-api";

// The list as a string, so React can tell when it changed (another tab, a new checkout).
const snapshot = () => JSON.stringify(savedGuestOrders());
function subscribe(listener: () => void): () => void {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

/**
 * «Мои заказы» for a guest: the orders this browser placed without an account, each opened by
 * its own link (`/orders/{id}?key=…`), and a prompt to sign in, which moves them into the
 * account. The app's «Мои заказы» lists a guest's orders on the phone the same way.
 */
export function GuestOrders() {
  const raw = useSyncExternalStore(subscribe, snapshot, () => "[]");
  const orders = useMemo(() => JSON.parse(raw) as { id: number; key: string }[], [raw]);
  const login = `/login?next=${encodeURIComponent("/account/orders")}`;
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <h1 className="mb-6 font-serif text-4xl font-bold">Мои заказы</h1>
      {orders.length === 0 ? (
        <Empty title="Войдите, чтобы видеть заказы">
          <p>Заказы, оформленные без регистрации в этом браузере, тоже появятся здесь.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-3">
            <Link href={login} className="btn btn-primary">
              Войти
            </Link>
            <Link href="/register" className="btn btn-outline">
              Регистрация
            </Link>
          </div>
        </Empty>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Заказы без регистрации, оформленные в этом браузере.{" "}
            <Link href={login} className="font-semibold text-gold underline">
              Войдите
            </Link>{" "}
            или{" "}
            <Link href="/register" className="font-semibold text-gold underline">
              зарегистрируйтесь
            </Link>
            , чтобы они перешли в аккаунт и вся история заказов была в одном месте.
          </p>
          <ul className="space-y-3">
            {orders.map((o) => (
              <GuestOrderRow key={o.id} id={o.id} orderKey={o.key} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function GuestOrderRow({ id, orderKey }: { id: number; orderKey: string }) {
  const { data: order, error } = useApi<Order>(`/orders/guest/${id}`, {
    headers: { "X-Order-Key": orderKey },
  });
  // Gone from the guest's reach (joined an account): nothing to open by this link.
  if (error?.status === 404) return null;
  return (
    <li>
      <Link
        href={`/orders/${id}?key=${encodeURIComponent(orderKey)}`}
        className="card flex flex-wrap items-center gap-x-4 gap-y-1 p-4 hover:border-ink"
      >
        <span className="font-semibold text-gold">Заказ № {id}</span>
        {order && (
          <>
            <StatusBadge status={order.status} />
            <span className="text-sm text-muted">{dateTime(order.created_at)}</span>
            <span className="ml-auto font-semibold">{money(order.net_total)}</span>
          </>
        )}
      </Link>
    </li>
  );
}
