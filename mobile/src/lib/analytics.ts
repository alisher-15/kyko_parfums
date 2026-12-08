import Constants from "expo-constants";
import { AppState, Platform } from "react-native";
import { api } from "./api";
import { prefs } from "./storage";

/**
 * The shop's own statistics, as on the website (frontend/src/lib/analytics.ts; backend
 * services/analytics.py): a visit beginning (the app's start, or its return after 30 minutes in
 * the background), a product screen opened, a search with its number of results, a volume put in
 * the cart, a tap on the WhatsApp button. Sent in small batches with a random id this phone makes
 * for itself, with the app's version; nothing about the person. Staff are left out. Never fails a
 * screen.
 */
type Event =
  | { kind: "view"; product_id: number }
  | { kind: "cart"; product_id: number }
  | { kind: "search"; query: string; results: number }
  | { kind: "session_start" }
  | { kind: "whatsapp_click"; context: string };

const DEVICE_KEY = "kyko.device";
const FLUSH_MS = 4000;
const VISIT_IDLE_MS = 30 * 60_000;
const PLATFORM = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
/** The app's version (app.json), so a release or an update that hurts can be seen. */
const APP_VERSION = Constants.expoConfig?.version ?? null;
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
    .then((id) =>
      api("/events", {
        body: { device: id, platform: PLATFORM, app_version: APP_VERSION, events },
      }),
    )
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

/**
 * Where an order comes from, for the checkout (POST /orders): the platform and the app's
 * version. Never the device id: the statistics stay not linked to a person.
 */
export function orderOrigin(): { platform: string; app_version: string | null } {
  return { platform: PLATFORM, app_version: APP_VERSION };
}

/** The screen the WhatsApp button was tapped on: "home" for the home screen, else its first part. */
export function screenContext(pathname: string): string {
  const first = pathname.split("/")[1] ?? "";
  return first.replace(/[^a-z0-9_-]/gi, "").slice(0, 32) || "home";
}

// A visit: the app's start (now), and its return after 30 minutes in the background.
let background: number | null = null;
track({ kind: "session_start" });

AppState.addEventListener("change", (state) => {
  if (state === "active") {
    if (background !== null && Date.now() - background > VISIT_IDLE_MS) {
      track({ kind: "session_start" });
    }
    background = null;
    return;
  }
  background ??= Date.now();
  // The app goes to the background: send what is left.
  if (queue.length) flush();
});
