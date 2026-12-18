// The query string of an API request (lib/api.ts). Plain logic with no React Native in it, so
// tests/import-report.test.mjs runs it in Node.

type QueryValue = string | number | boolean | null | undefined | (string | number)[];
export type Query = Record<string, QueryValue>;

/** Empty values are left out, and so is `false` (a filter that is off): send a flag whose
 * `false` matters to the server as text (`importQuery` in lib/import-report.ts). */
export function buildQuery(query?: Query): string {
  if (!query) return "";
  const parts: string[] = [];
  const push = (k: string, v: string | number | boolean) =>
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === "" || value === false) continue;
    if (Array.isArray(value)) value.forEach((v) => push(key, v));
    else push(key, value);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}
