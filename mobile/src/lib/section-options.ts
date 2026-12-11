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
  /** «Парфюмерия / Для неё»: what a search looks in (never the count). */
  path: string;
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
      path: name,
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

export interface CascadeOption {
  id: number;
  name: string;
  /** «Для неё · 409»; an empty node without the count. */
  label: string;
  count: number;
}

export interface CascadeLevel {
  /** The node whose groups this level lists; null for the sections. */
  parentId: number | null;
  options: CascadeOption[];
  /** The node of the value's path at this level, if any. */
  selected: number | null;
  /** Empty nodes left out at this level (shown on request). */
  hidden: number;
}

/**
 * The app product card's «Раздел» step by step: the sections, then the chosen section's groups,
 * then the chosen group's kinds, as on the server's three levels. Each level lists only the nodes
 * with products, unless its parent is in `showEmpty` (null for the sections); the node of the
 * value's own path is always there, even empty. A level is listed only when its parent has groups.
 */
export function sectionCascade<T extends SectionNode>(
  all: T[],
  { value = null, showEmpty = [] }: { value?: number | null; showEmpty?: (number | null)[] } = {},
): CascadeLevel[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const path: T[] = [];
  for (
    let node = value === null ? undefined : byId.get(value);
    node;
    node = node.parent_id === null ? undefined : byId.get(node.parent_id)
  ) {
    path.unshift(node);
  }
  const levels: CascadeLevel[] = [];
  for (let depth = 0; depth < 3; depth++) {
    const parentId = depth === 0 ? null : (path[depth - 1]?.id ?? undefined);
    if (parentId === undefined) break;
    const kids = all.filter((c) => c.parent_id === parentId);
    if (kids.length === 0) break;
    const selected = path[depth]?.id ?? null;
    const showAll = showEmpty.includes(parentId);
    const shown = kids.filter((c) => showAll || c.product_count > 0 || c.id === selected);
    levels.push({
      parentId,
      selected,
      hidden: kids.length - shown.length,
      options: shown.map((c) => ({
        id: c.id,
        name: c.name,
        label: c.product_count > 0 ? `${c.name} · ${c.product_count}` : c.name,
        count: c.product_count,
      })),
    });
  }
  return levels;
}

/**
 * The question before «Перенести все товары в…»: the target by its path, without the count, and
 * a warning when the products change kind (perfume fields hide in cosmetics, and so on).
 */
export function moveQuestion<T extends SectionNode & { kind?: string }>(
  all: T[],
  {
    from,
    to,
    count,
    kindLabel,
  }: { from: number; to: number; count: number; kindLabel: (kind: string) => string },
): string {
  const byId = new Map(all.map((c) => [c.id, c]));
  const what = `${count} ${plural(count, "товар", "товара", "товаров")}`;
  const name = (id: number) => pathNames(byId, id).join(" / ");
  const sectionKind = (id: number) => {
    let node = byId.get(id);
    while (node && node.parent_id !== null) node = byId.get(node.parent_id);
    return node?.kind;
  };
  const before = sectionKind(from);
  const after = sectionKind(to);
  const change =
    before && after && before !== after
      ? ` Они станут «${kindLabel(after)}»: поля, которых у этого вида нет, скроются (данные сохранятся).`
      : "";
  return `Перенести ${what} из «${name(from)}» в «${name(to)}»?${change}`;
}

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
