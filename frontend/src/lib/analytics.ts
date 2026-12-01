import { getTokens } from "./api";

/**
 * The shop's own statistics (backend services/analytics.py, «Аналитика» in the admin panel):
 * a product page opened, a search with its number of results, a volume put in the cart. Sent in
 * small batches with a random id this browser makes for itself; nothing about the person. Staff
 * are left out (here, and by the server from the session). Never fails a page.
 */
type Event =
  | { kind: "view"; product_id: number }
  | { kind: "cart"; product_id: number }
  | { kind: "search"; query: string; results: number };

const DEVICE_KEY = "kyko.device";
const FLUSH_MS = 4000;
let queue: Event[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let staff = false;

/** The signed-in user is staff: their clicks would drown the customers'. */
export function setAnalyticsStaff(isStaff: boolean): void {
  staff = isStaff;
  if (isStaff) queue = [];
}

function device(): string | null {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID().replace(/-/g, "")
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

function flush(keepalive = false): void {
  clearTimeout(timer);
  timer = undefined;
  const events = queue.splice(0, 50);
  const id = events.length ? device() : null;
  if (!id) return;
  const tokens = getTokens();
  void fetch("/api/events", {
    method: "POST",
    keepalive,
    headers: {
      "Content-Type": "application/json",
      ...(tokens ? { Authorization: `Bearer ${tokens.access_token}` } : {}),
    },
    body: JSON.stringify({ device: id, platform: "web", events }),
  }).catch(() => {});
}

// Searches counted lately, so one query typed in the search screen and then opened in the
// catalog counts once.
const searched = new Map<string, number>();

/** A search the shopper settled on (a suggestion tapped, «Найти», or a pause on the results). */
export function trackSearch(query: string, results: number): void {
  const key = query.trim().toLowerCase();
  if (!key) return;
  const now = Date.now();
  if (now - (searched.get(key) ?? 0) < 60_000) return;
  searched.set(key, now);
  track({ kind: "search", query: query.trim(), results });
}

export function track(event: Event): void {
  if (staff || typeof window === "undefined") return;
  queue.push(event);
  if (queue.length >= 20) flush();
  else timer ??= setTimeout(flush, FLUSH_MS);
}

// Leaving the page or the tab: send what is left.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && queue.length) flush(true);
  });
}
