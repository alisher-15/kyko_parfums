import { AppState, Platform } from "react-native";
import { api } from "./api";
import { prefs } from "./storage";

/**
 * The shop's own statistics, as on the website (frontend/src/lib/analytics.ts; backend
 * services/analytics.py): a product screen opened, a search with its number of results, a
 * volume put in the cart. Sent in small batches with a random id this phone makes for itself;
 * nothing about the person. Staff are left out. Never fails a screen.
 */
type Event =
  | { kind: "view"; product_id: number }
  | { kind: "cart"; product_id: number }
  | { kind: "search"; query: string; results: number };

const DEVICE_KEY = "kyko.device";
const FLUSH_MS = 4000;
const PLATFORM = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
let queue: Event[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let staff = false;
let device: Promise<string> | null = null;

/** The signed-in user is staff: their taps would drown the customers'. */
export function setAnalyticsStaff(isStaff: boolean): void {
  staff = isStaff;
  if (isStaff) queue = [];
}

function deviceId(): Promise<string> {
  device ??= prefs.get<string | null>(DEVICE_KEY, null).then(async (saved) => {
    if (saved) return saved;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random()
      .toString(36)
      .slice(2)}`.slice(0, 32);
    await prefs.set(DEVICE_KEY, id);
    return id;
  });
  return device;
}

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  const events = queue.splice(0, 50);
  if (!events.length) return;
  void deviceId()
    .then((id) => api("/events", { body: { device: id, platform: PLATFORM, events } }))
    .catch(() => {});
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
  if (staff) return;
  queue.push(event);
  if (queue.length >= 20) flush();
  else timer ??= setTimeout(flush, FLUSH_MS);
}

// The app goes to the background: send what is left.
AppState.addEventListener("change", (state) => {
  if (state !== "active" && queue.length) flush();
});
