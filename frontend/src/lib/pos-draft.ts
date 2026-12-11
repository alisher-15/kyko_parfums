// The till's receipt being rung up («Продажа в магазине»), kept in this tab's sessionStorage so
// a reload or a stray click doesn't lose it. It carries the sale's idempotency nonce, made with
// the first line: a reload, or a duplicated tab (the browser copies sessionStorage), sends the
// same request_key for the same receipt, so the server records it once. Dropped once the sale is
// recorded, the receipt is cleared, or the staff member signs out (`clearPosDraft` in auth.tsx).
const DRAFT_KEY = "kyko.pos.receipt";

export function readPosDraft<T extends object>(): Partial<T> {
  try {
    const draft = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? "{}") as Partial<T>;
    return draft && typeof draft === "object" ? draft : {};
  } catch {
    return {};
  }
}

export function writePosDraft(draft: object | null): void {
  try {
    if (draft === null) window.sessionStorage.removeItem(DRAFT_KEY);
    else window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // storage unavailable (private mode): the receipt lives only on this page
  }
}

export function clearPosDraft(): void {
  if (typeof window !== "undefined") writePosDraft(null);
}
