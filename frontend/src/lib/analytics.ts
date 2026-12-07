import { getTokens } from "./api";

/**
 * The shop's own statistics (backend services/analytics.py, «Аналитика» in the admin panel):
 * a visit beginning, a product page opened, a search with its number of results, a volume put in
 * the cart, a tap on the WhatsApp button. Sent in small batches with a random id this browser
 * makes for itself; nothing about the person. Staff are left out (here, and by the server from
 * the session). Never fails a page.
 */
type Event =
  | { kind: "view"; product_id: number }
  | { kind: "cart"; product_id: number }
  | { kind: "search"; query: string; results: number }
  | ({ kind: "session_start" } & FirstTouch)
  | { kind: "whatsapp_click"; context: string };

/** How the visit came: the link's utm_* and the site it came from (its host only). */
interface FirstTouch {
  source?: string;
  medium?: string;
  campaign?: string;
  referrer?: string;
}

interface Visit extends FirstTouch {
  /** The last moment of activity: a visit ends after 30 minutes without any. */
  last: number;
}

const DEVICE_KEY = "kyko.device";
const VISIT_KEY = "kyko.visit";
const VISIT_IDLE_MS = 30 * 60_000;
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

function readVisit(): Visit | null {
  try {
    return JSON.parse(
      sessionStorage.getItem(VISIT_KEY) ?? "null",
    ) as Visit | null;
  } catch {
    return null;
  }
}

function firstTouch(): FirstTouch {
  const touch: FirstTouch = {};
  try {
    const params = new URLSearchParams(location.search);
    const clip = (v: string | null) => v?.trim().slice(0, 100) || undefined;
    touch.source = clip(params.get("utm_source"));
    touch.medium = clip(params.get("utm_medium"));
    touch.campaign = clip(params.get("utm_campaign"));
    if (document.referrer) {
      const host = new URL(document.referrer).hostname;
      if (host && host !== location.hostname) touch.referrer = host;
    }
  } catch {
    // A referrer that isn't a URL: no first touch.
  }
  return touch;
}

/**
 * The visit of this tab, started now when there is none or the last was 30 minutes ago:
 * `session_start` with the first touch, which the checkout sends with the order (orderOrigin).
 * Kept in sessionStorage: a new tab is a new visit, as in GA.
 */
function visit(): Visit | null {
  if (typeof window === "undefined" || location.pathname.startsWith("/admin"))
    return null;
  const now = Date.now();
  let current = readVisit();
  if (!current || now - current.last > VISIT_IDLE_MS) {
    const touch = firstTouch();
    current = { ...touch, last: now };
    if (!staff) push({ kind: "session_start", ...touch });
  }
  current.last = now;
  try {
    sessionStorage.setItem(VISIT_KEY, JSON.stringify(current));
  } catch {
    // Storage is off: every page is a visit of its own then, which is still counted once a page.
  }
  return current;
}

/**
 * Where an order comes from, for the checkout (POST /orders): the platform and the visit's first
 * touch, utm_source or else the site it came from. Never the device id: the statistics stay not
 * linked to a person.
 */
export function orderOrigin(): {
  platform: "web";
  source: string | null;
  medium: string | null;
  campaign: string | null;
} {
  const v = typeof window === "undefined" ? null : readVisit();
  return {
    platform: "web",
    source: v?.source ?? v?.referrer ?? null,
    medium: v?.medium ?? (v?.source ? null : v?.referrer ? "referral" : null),
    campaign: v?.campaign ?? null,
  };
}

/** The page the WhatsApp button was tapped on: the first part of the path ("home" for /). */
export function pageContext(pathname: string): string {
  const first = pathname.split("/")[1] ?? "";
  const page = first === "products" ? "product" : first || "home";
  return page.replace(/[^a-z0-9_-]/gi, "").slice(0, 32) || "other";
}

/** The shopper is on a page (a new page, the tab back): a visit 30 minutes idle starts anew. */
export function touchVisit(): void {
  if (!staff) visit();
}

function push(event: Event): void {
  queue.push(event);
  if (queue.length >= 20) flush();
  else timer ??= setTimeout(flush, FLUSH_MS);
}

export function track(event: Event): void {
  if (staff || typeof window === "undefined") return;
  visit();
  push(event);
}

if (typeof document !== "undefined") {
  // A page of the shop opened: the visit begins (or goes on).
  visit();
  document.addEventListener("visibilitychange", () => {
    // Back to the tab after a while: a new visit.
    if (document.visibilityState === "visible") visit();
    // Leaving the page or the tab: send what is left.
    else if (queue.length) flush(true);
  });
}
