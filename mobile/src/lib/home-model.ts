// The home screen's blocks as the owner arranged them in «Главная страница» (GET /api/home), and
// the admin screen's editing of that list (GET/PUT /api/admin/home-blocks). Plain logic with no
// React Native in it, so tests/home-model.test.mjs runs it in Node. The hook is in home-blocks.ts.

/** Every block the app knows how to draw. The search is fixed above them all, not a block. */
export type HomeBlockKey =
  | "promotions"
  | "trust"
  | "start"
  | "hits"
  | "testers"
  | "decants"
  | "choice"
  | "budget"
  | "consult"
  | "recent"
  | "brands";

/** Today's order on the site and in the app: the home screen until the shop answers, or when it can't. */
export const DEFAULT_ORDER: HomeBlockKey[] = [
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
];

const KNOWN = new Set<string>(DEFAULT_ORDER);

export function isHomeBlockKey(key: string): key is HomeBlockKey {
  return KNOWN.has(key);
}

/** A block to draw. A null title or subtitle: the block's own (the app's default wording). */
export interface HomeBlock {
  key: HomeBlockKey;
  title: string | null;
  subtitle: string | null;
}

/** GET /api/home: only the blocks shown to this viewer today, in order. */
export interface HomeAnswer {
  blocks: { key: string; title?: string | null; subtitle?: string | null }[];
}

const text = (s: string | null | undefined): string | null => {
  const t = typeof s === "string" ? s.trim() : "";
  return t ? t : null;
};

/**
 * What the home screen draws: the shop's list (blocks this build doesn't know, from a newer shop,
 * are skipped, and a key twice counts once); every block in the default order with its own
 * wording while the answer is on its way and when it failed (an older shop without /api/home, no
 * connection), so the screen shows its goods at once and never opens empty. The screen draws the
 * shop's list in the same place with the same keys, so the blocks already shown are moved, not
 * mounted again.
 */
export function homeBlocks(answer: HomeAnswer | undefined): HomeBlock[] {
  if (answer && Array.isArray(answer.blocks)) {
    const seen = new Set<string>();
    const out: HomeBlock[] = [];
    for (const b of answer.blocks) {
      if (!b || !isHomeBlockKey(b.key) || seen.has(b.key)) continue;
      seen.add(b.key);
      out.push({ key: b.key, title: text(b.title), subtitle: text(b.subtitle) });
    }
    return out;
  }
  return DEFAULT_ORDER.map((key) => ({ key, title: null, subtitle: null }));
}

// ---------- «Тестеры» and «Распивы» in one row ----------

/** The two blocks drawn as one row with a «Тестеры | Распивы» switch when both are shown. */
export type Tryout = "testers" | "decants";

/** The React key of that row: the same whichever of the two comes first. */
export const TRYOUTS_KEY = "testers+decants";

/** One thing the home screen draws, in order: a block, or the two tryouts in one row. */
export type HomePlanItem<B extends { key: string } = HomeBlock> =
  | { kind: "block"; key: string; block: B }
  | {
      kind: "tryouts";
      key: typeof TRYOUTS_KEY;
      testers: B;
      decants: B;
      /** The one higher in the owner's order: the row opens on it. */
      first: Tryout;
    };

/**
 * The home screen's blocks as it draws them. When both «Тестеры» and «Распивы» are shown today,
 * they become one row with a switch, where the higher of the two stands (the other one draws
 * nothing); with only one of them, it is drawn alone as before. Every other block is as given.
 * The owner's constructor and the shop know nothing of this: it is how the app lays them out.
 */
export function homePlan<B extends { key: string }>(blocks: B[]): HomePlanItem<B>[] {
  const testers = blocks.find((b) => b.key === "testers");
  const decants = blocks.find((b) => b.key === "decants");
  const out: HomePlanItem<B>[] = [];
  let placed = false;
  for (const block of blocks) {
    if (testers && decants && (block.key === "testers" || block.key === "decants")) {
      if (!placed) {
        out.push({
          kind: "tryouts",
          key: TRYOUTS_KEY,
          testers,
          decants,
          first: block.key === "testers" ? "testers" : "decants",
        });
        placed = true;
      }
      continue;
    }
    out.push({ kind: "block", key: block.key, block });
  }
  return out;
}

// ---------- The admin's «Главная страница» ----------

export type HomeAudience = "all" | "retail" | "wholesale";

export const AUDIENCE_LABELS: Record<HomeAudience, string> = {
  all: "Всем",
  retail: "Рознице и гостям",
  wholesale: "Оптовикам",
};

/**
 * Words the admin adds to a block's name where its heading alone could be mistaken for another
 * block or for the trust row (whose «Подберём аромат» is not the WhatsApp advice block).
 */
const NAME_NOTES: Partial<Record<HomeBlockKey, string>> = { consult: "WhatsApp" };

/**
 * What both admins (this app's and the site's «Главная страница») call a block: the server's
 * default heading (`default_title`), with a note where it needs one. The site's
 * lib/home-blocks.ts has the same function.
 */
export function homeBlockName(key: string, defaultTitle: string | null | undefined): string {
  const name = text(defaultTitle) ?? key;
  const note = isHomeBlockKey(key) ? NAME_NOTES[key] : undefined;
  return note ? `${name} (${note})` : name;
}

/** A row of GET /api/admin/home-blocks. */
export interface HomeBlockRow {
  key: string;
  position: number;
  hidden: boolean;
  title: string | null;
  subtitle: string | null;
  starts_on: string | null;
  ends_on: string | null;
  audience: HomeAudience;
  default_title: string;
  default_subtitle: string | null;
  /** false: the block has no heading (banners, the trust row), so its title can't be changed. */
  titled: boolean;
}

/** A row as the form edits it: the texts and dates as typed («» = none). */
export interface HomeBlockDraft {
  key: string;
  hidden: boolean;
  title: string;
  subtitle: string;
  starts_on: string;
  ends_on: string;
  audience: HomeAudience;
  default_title: string;
  default_subtitle: string | null;
  titled: boolean;
}

export function toDrafts(rows: HomeBlockRow[]): HomeBlockDraft[] {
  return rows
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((r) => ({
      key: r.key,
      hidden: r.hidden,
      title: r.title ?? "",
      subtitle: r.subtitle ?? "",
      starts_on: r.starts_on ?? "",
      ends_on: r.ends_on ?? "",
      audience: r.audience,
      default_title: r.default_title,
      default_subtitle: r.default_subtitle,
      titled: r.titled,
    }));
}

/** The list with row `index` moved one place up (-1) or down (+1); the same list at an end. */
export function moveRow<T>(rows: T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (index < 0 || index >= rows.length || to < 0 || to >= rows.length) return rows;
  const next = rows.slice();
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What is wrong with a row's dates, in the admin's words, or null: a date is written 2026-11-30,
 * and the start can't come after the end (the server refuses both with 422 too).
 */
export function dateProblem(row: Pick<HomeBlockDraft, "starts_on" | "ends_on">): string | null {
  const from = row.starts_on.trim();
  const to = row.ends_on.trim();
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) {
    return "Дата пишется так: 2026-11-30.";
  }
  // ISO dates compare as text.
  if (from && to && from > to) return "Начало позже конца.";
  return null;
}

/** PUT /api/admin/home-blocks: every block once, in the new order; empty texts are null. */
export function toPutBody(rows: HomeBlockDraft[]) {
  return {
    blocks: rows.map((r) => ({
      key: r.key,
      hidden: r.hidden,
      title: r.titled ? text(r.title) : null,
      // A block without a heading has no line under it either.
      subtitle: r.titled ? text(r.subtitle) : null,
      starts_on: text(r.starts_on),
      ends_on: text(r.ends_on),
      audience: r.audience,
    })),
  };
}
