/**
 * The catalog card's quick «+»: a product with one variant (a bag, a cosmetic, an accessory) goes
 * to the cart straight from the list; a perfume still opens its page, where the volume is chosen.
 * Plain logic with no React Native in it, so tests/quick-add.test.mjs runs it in Node.
 */
import type { CategoryKind } from "./types";

export interface QuickAddProduct {
  kind: CategoryKind;
  /** GET /api/products: the only sellable variant when it is neither a tester nor a decant. */
  single_variant_id?: number | null;
}

/**
 * The variant the card's «+» adds, or null when the card shows no «+»: the staff don't shop
 * (lib/shopping.ts), perfumes choose a volume on their page, and the home page's tester and
 * decant cards sell something else than the product's only variant.
 */
export function quickAddVariant(
  product: QuickAddProduct,
  shopping: boolean,
  offerCard = false,
): number | null {
  if (!shopping || offerCard || product.kind === "perfume") return null;
  return product.single_variant_id ?? null;
}
