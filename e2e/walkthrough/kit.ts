import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { ADMIN, API, api, adminToken, type Json } from "../tests/support";

// Helpers of the PR #155 walkthrough (screens-pr155 only): screenshots of every step, notes of
// what was seen, phone-sized pages of the site and of the app's web build (:8081).

export { expect, api, adminToken, API };
export type { Json };

export const SITE = "http://localhost:3000";
export const APP = "http://localhost:8081";
export const SCREENS = path.join(__dirname, "..", "screens");
const NOTES = path.join(SCREENS, "NOTES.md");
export const PHONE = { width: 390, height: 844 };

fs.mkdirSync(SCREENS, { recursive: true });

/** A line in screens/NOTES.md and in the report: what the walkthrough saw. */
export function note(text: string): void {
  const title = test.info().title;
  fs.appendFileSync(NOTES, `- [${title}] ${text}\n`);
  test.info().annotations.push({ type: "note", description: text });
}

/** A screenshot of the visible part of the page, named in order. */
export async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(600); // images fade in
  await page.screenshot({ path: path.join(SCREENS, `${name}.png`), fullPage: opts.fullPage ?? false });
  // What a picture would show that text can tell too: sideways scroll and broken images.
  const look = await page
    .evaluate(() => ({
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      broken: [...document.images]
        .filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute("src"))
        .map((i) => i.getAttribute("src")!.slice(0, 120)),
      headings: [...document.querySelectorAll("h1,h2")].map((h) => (h as HTMLElement).innerText.trim()).filter(Boolean).slice(0, 6),
    }))
    .catch(() => null);
  if (look) {
    fs.appendFileSync(
      NOTES,
      `  - ${name}.png: ${page.url()} · overflow ${look.overflow}px · broken images ${look.broken.length ? look.broken.join(", ") : "0"} · h1/h2: ${look.headings.join(" | ")}\n`,
    );
    if (look.overflow > 0) note(`${name}: страница шире экрана на ${look.overflow}px`);
    if (look.broken.length) note(`${name}: не загрузились картинки: ${look.broken.join(", ")}`);
  }
}

/** JS errors in the browser are noted, not failed: the walkthrough looks at everything. */
function watch(page: Page) {
  page.on("pageerror", (e) => note(`JS ошибка на ${page.url()}: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (/status of 4\d\d|Failed to load resource/.test(t)) return;
    note(`console.error на ${page.url()}: ${t.slice(0, 300)}`);
  });
}

type Fixtures = {
  /** A new browser context (phone or computer), closed after the test. */
  newPage: (opts?: { phone?: boolean; tokens?: Tokens | null; camera?: boolean }) => Promise<Page>;
};

export interface Tokens {
  access_token: string;
  refresh_token: string;
}

export const test = base.extend<Fixtures>({
  page: async ({ page }, use) => {
    watch(page);
    await use(page);
  },
  newPage: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (opts = {}) => {
      const context = await openContext(browser, opts);
      contexts.push(context);
      const page = await context.newPage();
      watch(page);
      return page;
    });
    for (const c of contexts) await c.close();
  },
});

async function openContext(
  browser: Browser,
  { phone = true, tokens = null, camera = false }: { phone?: boolean; tokens?: Tokens | null; camera?: boolean },
): Promise<BrowserContext> {
  const context = await browser.newContext({
    locale: "ru-RU",
    baseURL: SITE,
    reducedMotion: "reduce",
    ...(phone
      ? { viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
      : { viewport: { width: 1280, height: 860 } }),
    ...(camera ? { permissions: ["camera"] } : {}),
  });
  if (tokens) {
    // The app's web build keeps its session in localStorage (mobile/src/lib/storage.ts).
    await context.addInitScript((t) => {
      if (location.port === "8081") localStorage.setItem("kyko.tokens", JSON.stringify(t));
    }, tokens);
  }
  return context;
}

export async function adminTokens(): Promise<Tokens> {
  const pair = await api("POST", "/auth/login", null, { email: ADMIN.email, password: ADMIN.password });
  return { access_token: pair.access_token, refresh_token: pair.refresh_token };
}

/** Open a page of the app's web build and wait until it has drawn something. */
export async function openApp(page: Page, route: string): Promise<void> {
  await page.goto(APP + route);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1500);
}

// ---------- Shop settings and products ----------

export async function showDecants(admin: string, on = true): Promise<void> {
  const settings = await api("GET", "/admin/settings/pricing", admin);
  await api("PUT", "/admin/settings/pricing", admin, { ...settings, show_decants: on });
}

let seq = 0;
export async function newBrand(admin: string, name: string): Promise<Json> {
  seq += 1;
  return api("POST", "/admin/brands", admin, { name: `${name} ${Date.now() % 100000}${seq}` });
}

export const DECANT_PRICES: Record<number, number> = { 3: 3500, 5: 5200, 10: 9400 };

/** Decants of 3/5/10 ml, priced and on sale. */
export function decantVolumes(photo: "generic" | "none" = "generic") {
  return [3, 5, 10].map((ml) => ({
    volume_ml: ml,
    is_decant: true,
    retail_price: DECANT_PRICES[ml],
    stock: 30,
    ...(photo === "generic" ? { photo_url: `/decants/${ml}.webp` } : {}),
  }));
}

/** Add priced decants to a product that has none yet (a demo product). */
export async function addDecants(admin: string, productId: number): Promise<void> {
  const p = await api("GET", `/admin/products/${productId}`, admin);
  for (const v of decantVolumes()) {
    const have = p.variants.find((x: Json) => x.is_decant && x.volume_ml === v.volume_ml);
    if (have) {
      await api("PATCH", `/admin/variants/${have.id}`, admin, {
        retail_price: v.retail_price,
        is_active: true,
        photo_url: v.photo_url,
        stock: 30,
        stock_note: "walkthrough",
      });
    } else {
      await api("POST", `/admin/products/${productId}/variants`, admin, v);
    }
  }
}

export async function demoProduct(admin: string, query: string): Promise<Json> {
  const found = await api("GET", `/admin/products?q=${encodeURIComponent(query)}`, admin);
  if (!found.items.length) throw new Error(`No product «${query}»`);
  return found.items[0];
}

// ---------- Pictures ----------

/** A real bottle photo that came with the code (frontend/public/bottles). */
export function bottlePhoto(file = "chanel-bleu-de-chanel.jpg"): Buffer {
  return fs.readFileSync(path.join(__dirname, "..", "..", "frontend", "public", "bottles", file));
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/**
 * A drawn "bottle" on white: a dark rounded body with a cap and a light label, centred
 * (an object alone on a white background, as a shop photo is). PNG, RGB.
 */
export function drawnBottlePng(w = 800, h = 1000): Buffer {
  const body = { x0: w * 0.27, x1: w * 0.73, y0: h * 0.3, y1: h * 0.88, r: w * 0.07 };
  const cap = { x0: w * 0.41, x1: w * 0.59, y0: h * 0.14, y1: h * 0.3 };
  const label = { x0: w * 0.36, x1: w * 0.64, y0: h * 0.5, y1: h * 0.64 };
  const inRounded = (x: number, y: number) => {
    if (x < body.x0 || x > body.x1 || y < body.y0 || y > body.y1) return false;
    const cx = Math.min(Math.max(x, body.x0 + body.r), body.x1 - body.r);
    const cy = Math.min(Math.max(y, body.y0 + body.r), body.y1 - body.r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= body.r ** 2;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      let rgb = [255, 255, 255];
      if (x >= cap.x0 && x <= cap.x1 && y >= cap.y0 && y <= cap.y1) rgb = [40, 34, 30];
      if (inRounded(x, y)) {
        // a little shading across the glass
        const t = (x - body.x0) / (body.x1 - body.x0);
        const shade = Math.round(30 + 50 * Math.sin(Math.PI * t));
        rgb = [shade + 60, shade + 20, shade + 25];
        if (x >= label.x0 && x <= label.x1 && y >= label.y0 && y <= label.y1) rgb = [232, 220, 196];
      }
      const i = row + 1 + x * 3;
      raw[i] = rgb[0];
      raw[i + 1] = rgb[1];
      raw[i + 2] = rgb[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** POST /admin/uploads as the admin panel does (kind=product): the stored photo's URL. */
export async function upload(admin: string, data: Buffer, name: string, type: string): Promise<Json> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)], { type }), name);
  const res = await fetch(`${API}/admin/uploads`, {
    method: "POST",
    headers: { Authorization: `Bearer ${admin}` },
    body: form,
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`upload → ${res.status} ${JSON.stringify(body)}`);
  return body;
}

/** Poll until `check` gives a truthy value, or give up and return the last one. */
export async function waitFor<T>(check: () => Promise<T>, ms = 30_000, step = 1000): Promise<T> {
  const until = Date.now() + ms;
  let last = await check();
  while (!last && Date.now() < until) {
    await new Promise((r) => setTimeout(r, step));
    last = await check();
  }
  return last;
}

/** Where an element is on the screen, or null. */
export async function box(page: Page, selector: ReturnType<Page["locator"]>) {
  return (await selector.count()) ? selector.first().boundingBox() : null;
}
