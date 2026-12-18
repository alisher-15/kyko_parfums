"use client";

import type { HomeBlockAudience, HomePublic } from "./types";
import { useApi } from "./use-api";

// The home page is a list of blocks the owner orders, hides, renames and schedules in «Главная
// страница» (GET /api/home sends the ones to show now). The search field is not a block: it
// always stays on top. The app's home screen has the same blocks and keys.

export const HOME_BLOCK_KEYS = [
  "promotions",
  "trust",
  "start",
  "hits",
  "testers",
  "decants",
  "choice",
  "budget",
  "consult",
  "recent",
  "brands",
] as const;

export type HomeBlockKey = (typeof HOME_BLOCK_KEYS)[number];

/** The order the page had before the owner could change it; shown until /home answers, or when it doesn't. */
export const DEFAULT_ORDER: readonly HomeBlockKey[] = HOME_BLOCK_KEYS;

/**
 * Words the admin adds to a block's name where its heading alone could be mistaken for another
 * block or for the trust row (whose «Подберём аромат» is not the WhatsApp advice block).
 */
const NAME_NOTES: Partial<Record<HomeBlockKey, string>> = { consult: "WhatsApp" };

/**
 * What both admins (the site's and the app's «Главная страница») call a block: the server's
 * default heading (`default_title`), with a note where it needs one. The app's
 * lib/home-model.ts has the same function.
 */
export function homeBlockName(key: string, defaultTitle: string | null | undefined): string {
  const name = defaultTitle?.trim() || key;
  const note = isHomeBlockKey(key) ? NAME_NOTES[key] : undefined;
  return note ? `${name} (${note})` : name;
}

export const AUDIENCE_LABELS: Record<HomeBlockAudience, string> = {
  all: "Всем",
  retail: "Рознице и гостям",
  wholesale: "Оптовикам",
};

export interface HomeBlock {
  key: HomeBlockKey;
  /** The owner's heading, or null for the block's own. */
  title: string | null;
  subtitle: string | null;
}

export function isHomeBlockKey(key: string): key is HomeBlockKey {
  return (HOME_BLOCK_KEYS as readonly string[]).includes(key);
}

/**
 * The blocks to show, in order. A key this build doesn't know (a block added later) is skipped,
 * and so is a repeated one. Empty titles count as none.
 */
export function homeBlocks(answer: HomePublic | null | undefined): HomeBlock[] {
  if (!answer) return DEFAULT_ORDER.map((key) => ({ key, title: null, subtitle: null }));
  const seen = new Set<string>();
  const blocks: HomeBlock[] = [];
  for (const b of answer.blocks ?? []) {
    if (!isHomeBlockKey(b.key) || seen.has(b.key)) continue;
    seen.add(b.key);
    blocks.push({ key: b.key, title: b.title?.trim() || null, subtitle: b.subtitle?.trim() || null });
  }
  return blocks;
}

/**
 * The home page's blocks for this visitor (the owner may show a block to retail or wholesale
 * buyers only, so it's asked again when the session changes). While /home is on its way, and
 * when it fails (an older API, no connection), the default order with the default headings, so
 * the page shows its goods at once and never opens empty; the owner's list replaces it when it
 * comes.
 */
export function useHomeBlocks(): HomeBlock[] {
  const { data } = useApi<HomePublic>("/home");
  return homeBlocks(data);
}
