import type { NewCardResult, PriceListReport, UnmatchedLine } from "./admin-types";
import type { PickedFile } from "./files";

/**
 * The review of a checked price list («Не сопоставлено» and what was done with each line).
 * A link, «Не наш товар», a card made from a line or taking one back changes the report here,
 * without sending the file again: the line leaves «Не сопоставлено» and is counted as matched
 * or ignored. Costs and prices of the lines handled so far are worked out by «Обновить отчёт»
 * and before «Применить», which check the file again. The site has the same (frontend/src/lib/price-review.ts). Plain logic with no React Native in
 * it, so tests/price-review.test.mjs runs it in Node.
 */

export type HandledKind = "linked" | "ignored" | "created";

export interface HandledLine {
  line: string;
  /** Every row of the list with this text (a line may repeat). */
  rows: UnmatchedLine[];
  kind: HandledKind;
  /** The volume it was linked to or made, for the list «Разобрано». */
  label: string | null;
  variant_id: number | null;
  made: NewCardResult | null;
}

export interface Review {
  report: PriceListReport;
  handled: HandledLine[];
  /** The supplier's latest uploaded list when the file was checked (null: none yet). */
  listId?: number | null;
  /** When the file was checked (ISO). */
  checkedAt?: string;
}

/** A line's text with spaces and case evened out, as the server keys links (price_lists.line_key). */
export function lineKey(text: string): string {
  return text.normalize("NFKC").split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

export function newReview(
  report: PriceListReport,
  listId: number | null = null,
  now = new Date(),
): Review {
  return { report, handled: [], listId, checkedAt: now.toISOString() };
}

/** A kept review older than this is not brought back: the file is asked for again. */
export const KEEP_REVIEW_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a kept review can't be applied any more: the supplier got a newer list since the file
 * was checked (on another device or tab: applying this file would bring old costs back), or it
 * is over a day old, or it was kept before the check time was recorded.
 */
export function reviewIsStale(
  review: Review,
  lastList: { id: number } | null | undefined,
  now = new Date(),
): boolean {
  if (review.listId === undefined || !review.checkedAt) return true;
  if ((lastList?.id ?? null) !== review.listId) return true;
  const age = now.getTime() - new Date(review.checkedAt).getTime();
  return !(age >= 0 && age < KEEP_REVIEW_MS);
}

/** The review after a line was linked, marked «не наш товар» or made into a card here. */
export function handle(
  review: Review,
  line: string,
  kind: HandledKind,
  info: { label?: string | null; variant_id?: number | null; made?: NewCardResult | null } = {},
): Review {
  const key = lineKey(line);
  const rows = review.report.unmatched.filter((u) => lineKey(u.line) === key);
  if (!rows.length) return review;
  const report = {
    ...review.report,
    unmatched: review.report.unmatched.filter((u) => lineKey(u.line) !== key),
    matched: review.report.matched + (kind === "ignored" ? 0 : rows.length),
    ignored: review.report.ignored + (kind === "ignored" ? rows.length : 0),
  };
  const done: HandledLine = {
    line: rows[0].line,
    rows,
    kind,
    label: info.label ?? null,
    variant_id: info.variant_id ?? null,
    made: info.made ?? null,
  };
  return {
    ...review,
    report,
    handled: [done, ...review.handled.filter((h) => lineKey(h.line) !== key)],
  };
}

/** The line back in «Не сопоставлено»: its link or card was taken back. */
export function restore(review: Review, line: string): Review {
  const key = lineKey(line);
  const done = review.handled.find((h) => lineKey(h.line) === key);
  if (!done) return review;
  const n = done.rows.length;
  const report = {
    ...review.report,
    unmatched: [...review.report.unmatched, ...done.rows].sort((a, b) => a.row - b.row),
    matched: review.report.matched - (done.kind === "ignored" ? 0 : n),
    ignored: review.report.ignored - (done.kind === "ignored" ? n : 0),
  };
  return { ...review, report, handled: review.handled.filter((h) => h !== done) };
}

/** The unmatched lines whose text has every word of the search (case and spaces aside). */
export function findLines(lines: UnmatchedLine[], query: string): UnmatchedLine[] {
  const words = lineKey(query).split(" ").filter(Boolean);
  if (!words.length) return lines;
  return lines.filter((u) => {
    const text = lineKey(`${u.line} ${u.barcode ?? ""}`);
    return words.every((w) => text.includes(w));
  });
}

/**
 * The last checked list of each supplier for this session of the app (the site keeps it in
 * sessionStorage): leaving «Поставщики» and coming back finds the review where it was. Gone
 * when the app is closed.
 */
const reviews = new Map<number, { file: PickedFile; review: Review }>();

export function loadReview(supplierId: number): { file: PickedFile; review: Review } | null {
  return reviews.get(supplierId) ?? null;
}

export function saveReview(supplierId: number, file: PickedFile | null, review: Review | null) {
  if (file && review) reviews.set(supplierId, { file, review });
  else reviews.delete(supplierId);
}
