// The admin's section pickers and filters, as on the website (frontend/src/lib/categories.ts
// `sectionChoices`): plain logic with no React Native, so node tests can import it.

interface SectionNode {
  id: number;
  parent_id: number | null;
  name: string;
  /** Products in this node and below it (GET /admin/categories), hidden ones too. */
  product_count: number;
}

export interface SectionOption {
  id: number;
  /** «Парфюмерия / Для неё · 409»; an empty node without the count. */
  label: string;
  depth: number;
  count: number;
}

function pathNames<T extends SectionNode>(byId: Map<number, T>, id: number): string[] {
  const names: string[] = [];
  for (
    let node = byId.get(id);
    node;
    node = node.parent_id === null ? undefined : byId.get(node.parent_id)
  ) {
    names.unshift(node.name);
  }
  return names;
}

/**
 * Only the nodes that have products (a section counts its groups', so their ancestors are in),
 * each as its path with the count. `showAll` adds the empty ones (the first product of a new
 * section goes there); the `selected` node is always in, even empty. `hidden` is how many empty
 * nodes were left out. The nodes come in tree order and keep it.
 */
export function sectionChoices<T extends SectionNode>(
  all: T[],
  { showAll = false, selected = null }: { showAll?: boolean; selected?: number | null } = {},
): { options: SectionOption[]; hidden: number } {
  const byId = new Map(all.map((c) => [c.id, c]));
  const options: SectionOption[] = [];
  let hidden = 0;
  for (const c of all) {
    if (!showAll && c.product_count === 0 && c.id !== selected) {
      hidden += 1;
      continue;
    }
    const names = pathNames(byId, c.id);
    const name = names.join(" / ");
    options.push({
      id: c.id,
      label: c.product_count > 0 ? `${name} · ${c.product_count}` : name,
      depth: names.length - 1,
      count: c.product_count,
    });
  }
  return { options, hidden };
}

/** «Показать все разделы (19 пустых)»: the toggle's words. */
export function showAllLabel(empty: number): string {
  const one = empty % 10 === 1 && empty % 100 !== 11;
  return `Показать все разделы (${empty} ${one ? "пустой" : "пустых"})`;
}

/** The ids of a node and of everything under it («Перенести все товары в…» can't go there). */
export function subtreeIds<T extends Pick<SectionNode, "id" | "parent_id">>(
  all: T[],
  id: number,
): Set<number> {
  const ids = new Set<number>([id]);
  // Tree order lists a node before its groups, but a moved node may not be: loop until stable.
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of all) {
      if (c.parent_id !== null && ids.has(c.parent_id) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return ids;
}
