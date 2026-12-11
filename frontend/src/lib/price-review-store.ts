import type { Review } from "./price-review";

/**
 * The last checked price list of each supplier, kept in sessionStorage so that leaving the
 * page (a product card opened from the report) doesn't lose the review. The file goes along as
 * a data URL while it is small enough, so «Обновить отчёт» and «Применить» need no new pick;
 * a bigger one is asked for again. Closing the tab forgets it all.
 */

const KEY = (supplierId: number) => `kyko.priceReview.${supplierId}`;
// sessionStorage holds about 5 MB per site; the report itself takes some of it.
const MAX_FILE = 2_500_000;

export interface StoredReview {
  fileName: string;
  review: Review;
  /** The file as a data URL, or null when it was too big to keep. */
  fileData: string | null;
}

export function loadReview(supplierId: number): StoredReview | null {
  try {
    const raw = sessionStorage.getItem(KEY(supplierId));
    return raw ? (JSON.parse(raw) as StoredReview) : null;
  } catch {
    return null;
  }
}

export function saveReview(supplierId: number, stored: StoredReview): void {
  try {
    sessionStorage.setItem(KEY(supplierId), JSON.stringify(stored));
  } catch {
    // Too big with the file: keep the review alone.
    try {
      sessionStorage.setItem(KEY(supplierId), JSON.stringify({ ...stored, fileData: null }));
    } catch {
      sessionStorage.removeItem(KEY(supplierId));
    }
  }
}

export function forgetReview(supplierId: number): void {
  try {
    sessionStorage.removeItem(KEY(supplierId));
  } catch {
    // storage closed: nothing kept
  }
}

/** The file as a data URL to keep, or null when it is too big. */
export function fileData(file: File): Promise<string | null> {
  if (file.size > MAX_FILE) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/** The kept file back as a File. */
export function fileFrom(data: string, name: string): File | null {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/.exec(data);
  if (!match) return null;
  try {
    const bytes = match[2] ? atob(match[3]) : decodeURIComponent(match[3]);
    const buf = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) buf[i] = bytes.charCodeAt(i);
    return new File([buf], name, { type: match[1] || "application/octet-stream" });
  } catch {
    return null;
  }
}
