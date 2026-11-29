import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { api } from "./api";
import { prefs } from "./storage";

/**
 * Orders placed without an account, as on the website: the shop gives each a secret key
 * (`guest_key`), and whoever has it sees and can cancel the order (`/orders/guest/{id}` with the
 * «X-Order-Key» header). The app keeps them on this phone, so «Мои заказы» lists them, and
 * signing in or registering moves them into the account (`claimGuestOrders`): only the phone
 * that placed an order holds its key, which proves it is this customer's.
 */
export interface GuestOrder {
  id: number;
  key: string;
  total: number;
  created_at: string;
}

const KEY = "kyko.guestOrders";

export async function guestOrders(): Promise<GuestOrder[]> {
  return prefs.get<GuestOrder[]>(KEY, []);
}

export async function rememberGuestOrder(order: GuestOrder): Promise<void> {
  const known = (await guestOrders()).filter((o) => o.id !== order.id);
  await prefs.set(KEY, [order, ...known].slice(0, 50));
}

/** The guest orders on this phone, read again whenever the screen comes into view. */
export function useGuestOrders(): GuestOrder[] {
  const [orders, setOrders] = useState<GuestOrder[]>([]);
  useFocusEffect(
    useCallback(() => {
      void guestOrders().then(setOrders);
    }, []),
  );
  return orders;
}

/**
 * Signed in: this phone's guest orders join the account (`POST /orders/claim`), so the
 * account's «Мои заказы» lists them. Returns how many joined; quiet on failure (tried again at
 * the next start or sign-in).
 */
export async function claimGuestOrders(): Promise<number> {
  const orders = await guestOrders();
  if (!orders.length) return 0;
  try {
    const { claimed } = await api<{ claimed: number[] }>("/orders/claim", {
      body: { orders: orders.map((o) => ({ id: o.id, key: o.key })) },
    });
    // Claimed, already someone's or no longer valid: either way nothing is left to do.
    const sent = new Set(orders.map((o) => o.id));
    await prefs.set(
      KEY,
      (await guestOrders()).filter((o) => !sent.has(o.id)),
    );
    return claimed.length;
  } catch {
    return 0;
  }
}
