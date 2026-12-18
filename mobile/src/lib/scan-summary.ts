import type { AdminProduct, VariantSearchItem } from "./admin-types";
import { api, ApiError } from "./api";
import { volumeLabel } from "./format";

// Same rules as frontend/src/lib/scan-summary.ts.

/** What a code scanned in «Товары» found. */
export type ScanHit =
  /** The volume that carries the barcode (or the SKU): its summary opens. */
  | { kind: "variant"; productId: number; variantId: number; title: string }
  /** No volume has the code, but one product's search finds it: its card opens. */
  | { kind: "product"; productId: number; title: string }
  /** Several products' search finds it: the list shows them. */
  | { kind: "many"; total: number }
  | { kind: "none" };

/** The volume a code belongs to (GET /admin/barcodes/{code}), else the products search. */
export async function findScanned(code: string): Promise<ScanHit> {
  try {
    const v = await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(code)}`);
    const label = volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant);
    return {
      kind: "variant",
      productId: v.product_id,
      variantId: v.variant_id,
      title: `${v.brand_name} ${v.product_name}${label ? `, ${label}` : ""}`,
    };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const found = await api<{ items: AdminProduct[]; total: number }>("/admin/products", {
    query: { q: code, page_size: 2 },
  });
  if (found.total === 0) return { kind: "none" };
  if (found.total === 1) {
    const p = found.items[0];
    return { kind: "product", productId: p.id, title: `${p.brand.name} ${p.name}` };
  }
  return { kind: "many", total: found.total };
}

/** The markup of a price on the cost, whole percent: (price / cost − 1) × 100. */
export function markupOf(price: number | null, cost: number | null): number | null {
  if (price === null || cost === null || !(cost > 0) || !(price > 0)) return null;
  return Math.round((price / cost - 1) * 100);
}

/** «+60%», «−5%». */
export function markupText(markup: number | null): string {
  if (markup === null) return "";
  return markup < 0 ? `−${Math.abs(markup)}%` : `+${markup}%`;
}

/**
 * A code scanned by a cashier or the warehouse («Скан» tab): the volume that carries it, as the
 * till looks it up (the cost blanked by the API), or null when no volume has it. The products
 * search and the product card are the owner's, so a code no volume carries is simply not found.
 */
export async function findScannedVolume(code: string): Promise<VariantSearchItem | null> {
  try {
    return await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(code)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}
