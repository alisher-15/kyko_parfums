// The «Каталог» tab's first screen (components/catalog-tree.tsx), worked out from the shop's
// sections (GET /api/categories) and a few counts (GET /api/products?…&page_size=1), as Baymard
// advises for a shop that is almost all perfume: gender is a filter reached by «Для кого» tiles,
// not a copied tree; the perfume block is open and leads; the small sections stay folded below
// it; every entry shows its count, and an entry with nothing in it is left out. Plain logic with
// no React Native in it, so tests/catalog-tree.test.mjs runs it in Node.

export type Params = Record<string, string | number>;

/**
 * The query of an entry's count and picture: its most popular product, a page of one. The home
 * screen's «С чего начнём?» tiles ask the very same, so the two share one cached answer.
 */
export function countQuery(params: Params): Params {
  return { ...params, sort: "popular", page_size: 1 };
}

export interface Entry {
  key: string;
  title: string;
  params: Params;
  /** A line under the title instead of nothing: «дешевле флакона». */
  note?: string;
}

/** «Для кого»: the three genders, each a filter on the whole catalog. */
export const GENDER_ENTRIES: Entry[] = [
  { key: "female", title: "Для неё", params: { gender: "female" } },
  { key: "male", title: "Для него", params: { gender: "male" } },
  { key: "unisex", title: "Унисекс", params: { gender: "unisex" } },
];

/** The perfume block's own entries after «Все ароматы»: filters, not sections. */
export const PERFUME_ENTRIES: Entry[] = [
  { key: "top", title: "Ниша и люкс", params: { top: "true" } },
  { key: "tester", title: "Тестеры", params: { tester: "true" }, note: "дешевле флакона" },
  { key: "decant", title: "Распивы", params: { decant: "true" } },
];

/** The whole catalog: «Все товары» at the end, and «Все ароматы» when there is no perfume section. */
export const ALL_ENTRY: Entry = { key: "all", title: "Все товары", params: {} };

/** Every count the screen asks for, in this order. */
export const COUNTED: Entry[] = [...GENDER_ENTRIES, ...PERFUME_ENTRIES, ALL_ENTRY];

export interface TreeNode {
  id: number;
  parent_id: number | null;
  name: string;
  kind: string;
  product_count: number;
}

/** Where a row leads: a list of products, or a node of the tree (its groups, step by step). */
export type Target =
  { kind: "products"; title: string; params: Params } | { kind: "node"; id: number; name: string };

export interface Row {
  key: string;
  title: string;
  /** null: the count couldn't be read (the row is still offered). */
  count: number | null;
  note?: string;
  target: Target;
}

export interface Section {
  id: number;
  name: string;
  count: number;
  /** Empty: the row opens the section's products at once; else it unfolds to these. */
  rows: Row[];
}

export interface CatalogTree {
  /** The perfume block's heading: its section's name, «Парфюмерия» without one. */
  perfumeTitle: string;
  perfume: Row[];
  sections: Section[];
  /** The whole catalog's count, for «Все товары» (null when it couldn't be read). */
  total: number | null;
}

/** A count, or null when its request failed; `undefined` in the map counts as failed too. */
export type Counts = Record<string, number | null | undefined>;

const shown = (r: Row) => r.count === null || r.count > 0;

function nodeRow(n: TreeNode): Row {
  return {
    key: `node-${n.id}`,
    title: n.name,
    count: n.product_count,
    target: { kind: "node", id: n.id, name: n.name },
  };
}

/** The tiles of «Для кого» that have something in them. */
export function genderTiles(counts: Counts): Entry[] {
  return GENDER_ENTRIES.filter((e) => (counts[e.key] ?? 0) > 0);
}

/**
 * The tree below «Для кого»: the perfume block («Все ароматы», «Ниша и люкс», «Тестеры»,
 * «Распивы», then the perfume section's own groups) and every other section with its groups.
 * The perfume section is the first one of kind "perfume", as the home screen takes it.
 */
export function buildTree(nodes: TreeNode[], counts: Counts): CatalogTree {
  const roots = nodes.filter((n) => n.parent_id === null);
  const childrenOf = (id: number) => nodes.filter((n) => n.parent_id === id);
  const perfume = roots.find((n) => n.kind === "perfume");
  const total = counts[ALL_ENTRY.key] ?? null;

  const allScents: Row = perfume
    ? {
        key: "all-perfume",
        title: "Все ароматы",
        count: perfume.product_count,
        target: { kind: "products", title: perfume.name, params: { category_id: perfume.id } },
      }
    : {
        key: "all-perfume",
        title: "Все ароматы",
        count: total,
        target: { kind: "products", title: "Все ароматы", params: {} },
      };
  const filters: Row[] = PERFUME_ENTRIES.map((e) => ({
    key: e.key,
    title: e.title,
    count: counts[e.key] ?? null,
    note: e.note,
    target: { kind: "products", title: e.title, params: e.params },
  }));
  const groups = perfume ? childrenOf(perfume.id).map(nodeRow) : [];

  const sections: Section[] = roots
    .filter((n) => n !== perfume && n.product_count > 0)
    .map((n) => {
      const kids = childrenOf(n.id).map(nodeRow).filter(shown);
      return {
        id: n.id,
        name: n.name,
        count: n.product_count,
        rows: kids.length
          ? [
              {
                key: `all-${n.id}`,
                title: "Все товары раздела",
                count: n.product_count,
                target: { kind: "products", title: n.name, params: { category_id: n.id } },
              },
              ...kids,
            ]
          : [],
      };
    });

  return {
    perfumeTitle: perfume?.name ?? "Парфюмерия",
    perfume: [allScents, ...filters, ...groups].filter(shown),
    sections,
    total,
  };
}
