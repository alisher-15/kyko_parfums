// Server-side helpers for what search engines and link previews read: the site's own address
// and the public catalog, fetched from the API directly (not through the /api rewrite).
import { cache } from "react";
import type { Brand, Category, ProductDetail, PromotionPublic } from "@/lib/types";

/** The public address: SITE_URL (your domain), else Render's own, else local. */
export const SITE_URL = (
  process.env.SITE_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  "http://localhost:3000"
).replace(/\/+$/, "");

const BACKEND_URL = (process.env.BACKEND_URL ?? "http://localhost:8000").replace(/\/+$/, "");

/** An absolute URL for a path on this site; absolute URLs (R2 photos) stay as they are. */
export function absoluteUrl(pathOrUrl: string): string {
  return /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : `${SITE_URL}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

/** The link preview picture (public/og.png), for pages and products without a photo. Static
 *  pages are made by `next build`, so the address must be known then too (see the Dockerfile). */
export const SITE_IMAGE = { url: absoluteUrl("/og.png"), width: 1200, height: 630, alt: "Kyko" };

/** Link preview fields of every page. A page's own openGraph replaces the layout's whole, so
 *  pages that set one spread these into it. */
export const SITE_OPEN_GRAPH = {
  siteName: "Kyko",
  locale: "ru_RU",
  type: "website" as const,
  images: [SITE_IMAGE],
};

/** A public API answer as a guest sees it: the data, or the status that refused it (null: the API
 *  didn't answer). `revalidate` keeps the answer that many seconds for all requests (names of
 *  sections and brands for page titles); without it every call asks the API. */
async function fetchPublic<T>(
  path: string,
  revalidate?: number,
): Promise<{ data: T; status: number } | { data: null; status: number | null }> {
  try {
    const res = await fetch(`${BACKEND_URL}/api${path}`, {
      signal: AbortSignal.timeout(5000),
      ...(revalidate ? { next: { revalidate } } : {}),
    });
    return res.ok ? { data: (await res.json()) as T, status: res.status } : { data: null, status: res.status };
  } catch {
    return { data: null, status: null };
  }
}

/** A public API answer as a guest sees it, or null when the API is down or says no. */
export async function publicApi<T>(path: string, revalidate?: number): Promise<T | null> {
  return (await fetchPublic<T>(path, revalidate)).data;
}

/** A product as a guest sees it; asked once per page render (metadata and page share it).
 *  `missing` only when the API said 404 (hidden, deleted or never was): an API that is down
 *  must not turn the shop's pages into «not found» for search engines. */
export const publicProduct = cache(
  async (id: number): Promise<{ product: ProductDetail | null; missing: boolean }> => {
    if (!Number.isInteger(id) || id <= 0) return { product: null, missing: true };
    const { data, status } = await fetchPublic<ProductDetail>(`/products/${id}`);
    return { product: data, missing: status === 404 };
  },
);

/** The catalog tree as a guest sees it (nodes with active products), kept a few minutes. */
export const publicCategories = cache(() => publicApi<Category[]>("/categories", 300));

/** A brand by id, kept a few minutes; `missing` only when the API said there is none (an API that
 *  is down is not a missing brand). */
export const publicBrand = cache(async (id: number): Promise<{ brand: Brand | null; missing: boolean }> => {
  if (!Number.isInteger(id) || id <= 0) return { brand: null, missing: true };
  const { data, status } = await fetchPublic<Brand>(`/brands/${id}`, 300);
  return { brand: data, missing: status === 404 };
});

/** A promotion running today, kept a minute; `missing` when the API said it is over or never was. */
export const publicPromotion = cache(
  async (id: number): Promise<{ promotion: PromotionPublic | null; missing: boolean }> => {
    if (!Number.isInteger(id) || id <= 0) return { promotion: null, missing: true };
    const { data, status } = await fetchPublic<PromotionPublic>(`/promotions/${id}`, 60);
    return { promotion: data, missing: status === 404 };
  },
);

/** A JSON-LD block for a <script type="application/ld+json">, with "<" escaped so a text from the
 *  catalog can't close the script tag. */
export function jsonLdHtml(data: unknown): { __html: string } {
  return { __html: JSON.stringify(data).replace(/</g, "\\u003c") };
}
