// «Группа ароматов» in the catalog's filters (components/catalog.tsx; the website's FilterPanel
// does the same): plain logic, tested by node.

/** The commonest groups shown before «Ещё». */
export const GROUPS_SHOWN = 8;

export interface GroupCount {
  name: string;
  /** 0 when the server is older and sends only the names. */
  count: number;
}

/**
 * The groups to offer, the commonest first: `category_counts` when the server sends it (sorted
 * there), else the plain names. Until «Ещё» only the first eight, plus any chosen beyond them, so
 * a ticked group never hides; `more` is how many «Ещё» would add.
 */
export function groupChoices(
  data: { categories: string[]; category_counts?: GroupCount[] },
  { selected = [], showAll = false }: { selected?: string[]; showAll?: boolean } = {},
): { shown: GroupCount[]; more: number } {
  const all = data.category_counts ?? data.categories.map((name) => ({ name, count: 0 }));
  if (showAll || all.length <= GROUPS_SHOWN) return { shown: all, more: 0 };
  const shown = all.filter((g, i) => i < GROUPS_SHOWN || selected.includes(g.name));
  return { shown, more: all.length - shown.length };
}
