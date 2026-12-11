// Decant prices from the bottle («Цены распивов») and a tester's prices from its bottle: the
// server's rule (backend/app/services/decant_prices.py), for the card's preview. The site has the
// same file (frontend/src/lib/decant-prices.ts). Pure: the multiplier and the discount the owner
// last used are remembered by the card (components/admin/variants.tsx).

export const DECANT_MULTIPLIER = 1.5;
export const TESTER_DISCOUNT = 10;

export interface PricedVolume {
  volume_ml: number | null;
  option?: string;
  is_tester: boolean;
  is_decant?: boolean;
  retail_price: number;
  /** Shown on the site («На сайте»); a hidden bottle's price is never the decants' source. */
  is_active?: boolean;
}

/** Products per «Цены распивов» request (the server's `product_ids` limit). */
export const DECANT_BULK_CHUNK = 2000;

/** `items` in parts of `size`. */
export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** In whole tenge, rounded up to 100 ₸ (to 10 ₸ under 5 000 ₸): suppliers.round_up. */
export function roundUpPrice(price: number): number {
  const whole = Math.round(price);
  const step = whole < 5000 ? 10 : 100;
  return Math.ceil(whole / step) * step;
}

/** The largest priced bottle shown on the site (not a tester, not a decant): what «₸ за мл» comes from. */
export function bottleFor<T extends PricedVolume>(variants: T[]): T | null {
  let best: T | null = null;
  for (const v of variants) {
    if (
      v.is_decant ||
      v.is_tester ||
      v.is_active === false ||
      !v.volume_ml ||
      !(v.retail_price > 0)
    )
      continue;
    if (
      !best ||
      v.volume_ml > (best.volume_ml ?? 0) ||
      (v.volume_ml === best.volume_ml && v.retail_price > best.retail_price)
    )
      best = v;
  }
  return best;
}

/** The suggested «₸ за мл»: the bottle's retail price per ml × the multiplier, in whole tenge. */
export function suggestedPerMl(bottle: PricedVolume | null, multiplier: number): number | null {
  if (!bottle || !bottle.volume_ml || !(multiplier > 0)) return null;
  // (less a hair: 900 × 1.5 must stay 1 350, not become 1 351 by a float's last digit)
  return Math.ceil((bottle.retail_price / bottle.volume_ml) * multiplier - 1e-6);
}

/** A decant's price at «₸ за мл». */
export function decantPrice(perMl: number, ml: number): number {
  return roundUpPrice(perMl * ml);
}

/** A tester's price: the bottle's minus `percent`, rounded up like any shop price; null stays null. */
export function testerPrice(price: number | null | undefined, percent: number): number | null {
  if (price === null || price === undefined) return null;
  return roundUpPrice(price * (1 - percent / 100));
}

/** Whether a bottle already has its tester (the same volume and option). */
export function hasTester(variants: PricedVolume[], bottle: PricedVolume): boolean {
  return variants.some(
    (v) =>
      v.is_tester && v.volume_ml === bottle.volume_ml && (v.option ?? "") === (bottle.option ?? ""),
  );
}

/** «1,5» or «1.5» typed; NaN when it isn't a number. */
export function parseNumber(text: string): number {
  return Number(text.replace(/\s/g, "").replace(",", "."));
}
