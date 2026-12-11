/**
 * The till's cash helper, as on the website's «Продажа в магазине»: what the buyer handed over
 * and the change. Worked out on the device only; the sale records the total. Plain logic, tested
 * in tests/till.test.mjs.
 */

/** «10 000», «10000,5» → 10000 / 10000.5; null when nothing or not a number was typed. */
export function parseAmount(text: string): number | null {
  const clean = text.replace(/[\s ]/g, "").replace(",", ".");
  if (!clean) return null;
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  return Number(clean);
}

/** The change to give (`change`), or how much is still missing (`short`); null: nothing typed. */
export function changeDue(
  total: number,
  received: string,
): { change: number } | { short: number } | null {
  const got = parseAmount(received);
  if (got === null) return null;
  return got >= total
    ? { change: Math.round((got - total) * 100) / 100 }
    : { short: Math.round((total - got) * 100) / 100 };
}
