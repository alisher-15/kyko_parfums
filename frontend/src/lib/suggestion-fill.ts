/**
 * «Фото и описание из базы ароматов» in a new product's form: what a chosen fragrance writes
 * into the form's own fields. Plain logic, the same file on the site and in the app.
 *
 * The rule: a suggestion fills only what is empty, and later replaces only what it wrote itself
 * and nobody changed since. A field the owner typed (or «Создать похожий» brought) stays; it is
 * listed as «kept», and replaced only when the owner presses «Заменить».
 */

export type FillKey =
  | "name"
  | "type"
  | "gender"
  | "category"
  | "top_notes"
  | "mid_notes"
  | "base_notes"
  | "description";

export const FILL_KEYS: FillKey[] = [
  "name",
  "type",
  "gender",
  "category",
  "top_notes",
  "mid_notes",
  "base_notes",
  "description",
];

export const FILL_LABELS: Record<FillKey, string> = {
  name: "название",
  type: "тип",
  gender: "пол",
  category: "группа ароматов",
  top_notes: "верхние ноты",
  mid_notes: "ноты сердца",
  base_notes: "базовые ноты",
  description: "описание",
};

export type Fields = Record<FillKey, string>;
/** What the suggestion wrote into each field (and the field still says). */
export type Filled = Partial<Record<FillKey, string>>;

/** The parts of a chosen fragrance the form takes (SuggestionChoice of the panel). */
export interface FillChoice {
  card: { name: string; type: string | null; gender: string | null } | null;
  /** Not a low guess (or the owner ticked something of it). */
  sure: boolean;
  usePhoto: boolean;
  useFacts: boolean;
  description: string;
  topNotes: string;
  midNotes: string;
  baseNotes: string;
  group: string;
}

const PERFUME_ONLY: FillKey[] = ["type", "category", "top_notes", "mid_notes", "base_notes"];

/** What a choice offers each field; "" where it has nothing. Not a perfume: no perfume fields. */
export function offeredFields(c: FillChoice, perfume = true): Fields {
  // A doubtful guess writes nothing, not even its name, type or gender, until the owner ticks it.
  const card = takesFields(c) ? c.card : null;
  const out: Fields = {
    name: card?.name.trim() ?? "",
    type: card?.type?.trim() ?? "",
    gender: card?.gender ?? "",
    category: card && c.useFacts ? c.group.trim() : "",
    top_notes: card && c.useFacts ? c.topNotes.trim() : "",
    mid_notes: card && c.useFacts ? c.midNotes.trim() : "",
    base_notes: card && c.useFacts ? c.baseNotes.trim() : "",
    description: card && c.useFacts ? c.description.trim() : "",
  };
  if (!perfume) for (const k of PERFUME_ONLY) out[k] = "";
  return out;
}

/** A choice whose name, type and gender go into the form (and whose brand may be picked). */
export function takesFields(c: {
  card: unknown;
  sure: boolean;
  usePhoto: boolean;
  useFacts: boolean;
}) {
  return !!c.card && (c.sure || c.usePhoto || c.useFacts);
}

interface Choosable {
  card: { url: string } | null;
  sure: boolean;
  usePhoto: boolean;
  useFacts: boolean;
}

/**
 * The choice a new answer makes. A tick keeps the card object and is taken as it is. The same
 * fragrance again (a new search, or a Parfumo match picked for the notes) keeps the owner's photo
 * tick, and the notes tick when it already had notes, when it was sure before; a low guess that
 * comes back sure (more of the name typed, a barcode that matched) is taken as the new answer says. Another fragrance never takes the place of a
 * photo the owner uploaded: they tick it themselves.
 */
export function nextChoice<C extends Choosable>(
  prev: C,
  picked: C,
  ownPhoto: boolean,
  prevHadFacts: boolean,
): C {
  if (picked.card === prev.card) return picked;
  if (picked.card && prev.card && picked.card.url === prev.card.url && prev.sure)
    return {
      ...picked,
      sure: true,
      usePhoto: prev.usePhoto,
      useFacts: prevHadFacts ? prev.useFacts : picked.useFacts,
    };
  return ownPhoto && picked.card ? { ...picked, usePhoto: false } : picked;
}

/** «Coco  mademoiselle» and «Coco Mademoiselle» say the same: not worth a «Заменить». */
export function sameText(a: string, b: string): boolean {
  return (
    a.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru") ===
    b.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru")
  );
}

export interface FillResult {
  form: Fields;
  filled: Filled;
  /** Fields the owner filled that the suggestion would say otherwise. */
  kept: FillKey[];
}

/** The form after a choice: empty and suggestion-written fields take the offer. */
export function fillFields(form: Fields, filled: Filled, offer: Fields): FillResult {
  const next: Fields = { ...form };
  const wrote: Filled = {};
  const kept: FillKey[] = [];
  for (const k of FILL_KEYS) {
    const cur = form[k];
    const mine = filled[k] !== undefined && cur === filled[k];
    if (!cur.trim() || mine) {
      next[k] = offer[k];
      if (offer[k]) wrote[k] = offer[k];
    } else if (offer[k] && !sameText(cur, offer[k])) {
      kept.push(k);
    }
  }
  return { form: next, filled: wrote, kept };
}

/** «Заменить»: the kept fields take the offer too, and count as the suggestion's. */
export function replaceKept(
  form: Fields,
  filled: Filled,
  offer: Fields,
  keys: FillKey[],
): FillResult {
  const next: Fields = { ...form };
  const wrote: Filled = { ...filled };
  for (const k of keys) {
    if (!offer[k]) continue;
    next[k] = offer[k];
    wrote[k] = offer[k];
  }
  return { form: next, filled: wrote, kept: [] };
}

/** Latin letters and digits only: «Dolce&Gabbana» → «dolce gabbana», «Hermès» → «hermes». */
export function foldName(value: string): string {
  return value
    .replace(/&/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/g, " ")
    .trim();
}

/** The shop's brand a fragrance's brand names, if exactly one fits. */
export function brandFor<B extends { id: number; name: string }>(
  brands: B[],
  name: string,
): B | null {
  const want = foldName(name);
  if (!want) return null;
  const same = brands.filter((b) => foldName(b.name) === want);
  if (same.length === 1) return same[0];
  // «Kilian» in the database, «By Kilian» in the shop (or the other way round).
  const near = brands.filter((b) => {
    const have = foldName(b.name);
    return have && (have === `by ${want}` || want === `by ${have}`);
  });
  return near.length === 1 ? near[0] : null;
}

/** What to look for: the brand and name, or nothing while either is missing. */
export function searchKey(
  brand: string,
  name: string,
  type: string,
  barcode: string,
): string | null {
  const b = brand.trim();
  const n = name.trim();
  if (!b || n.length < 2) return null;
  return [b, n, type.trim(), barcode.replace(/\s/g, "")].join("|");
}

/** A paste of a fragrance link into the link field: taken at once, without «Взять по ссылке». */
export function looksLikePastedLink(before: string, after: string): boolean {
  if (after.length - before.length < 12) return false;
  return /(fragrantica|parfumo)\.[a-z.]+\/\S+/i.test(after);
}
