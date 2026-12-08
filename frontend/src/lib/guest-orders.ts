import { api } from "./api";

/**
 * Orders this browser placed without an account. Each link's key is kept here at checkout, so
 * that signing in or registering afterwards moves those orders into the account
 * (`POST /orders/claim`): the key proves the order is this customer's. Only the browser that
 * placed the order keeps it: opening someone's guest link must never add it to your account.
 */
interface GuestOrderKey {
  id: number;
  key: string;
}

const STORAGE_KEY = "kyko.guestOrders";
/** Sent on `window` once orders have joined the account: «Мои заказы» reloads. */
export const ORDERS_CLAIMED_EVENT = "kyko:orders-claimed";

function read(): GuestOrderKey[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? (list as GuestOrderKey[]) : [];
  } catch {
    return [];
  }
}

function write(list: GuestOrderKey[]): void {
  try {
    if (list.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the order stays reachable by its link.
  }
}

/** After a guest checkout: remember the order for the account the customer may sign in to. */
export function rememberGuestOrder(id: number, key: string): void {
  write([{ id, key }, ...read().filter((o) => o.id !== id)].slice(0, 50));
}

/** Signed in: move this browser's guest orders into the account. Quiet on failure. */
export async function claimGuestOrders(): Promise<void> {
  const orders = read();
  if (!orders.length) return;
  try {
    const { claimed } = await api<{ claimed: number[] }>("/orders/claim", { body: { orders } });
    // Claimed, already someone's or no longer valid: either way nothing is left to do.
    const sent = new Set(orders.map((o) => o.id));
    write(read().filter((o) => !sent.has(o.id)));
    if (claimed.length) window.dispatchEvent(new Event(ORDERS_CLAIMED_EVENT));
  } catch {
    // Offline or the session ended: tried again at the next sign-in or page load.
  }
}

/** The guest orders this browser keeps, newest first: «Мои заказы» lists them for a guest. */
export function savedGuestOrders(): GuestOrderKey[] {
  return read().filter((o) => Number.isInteger(o?.id) && typeof o?.key === "string");
}
