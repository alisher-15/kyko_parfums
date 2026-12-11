"use client";

import type { AdminCategory, Category, CategoryKind } from "./types";
import { plural } from "./format";
import { useApi } from "./use-api";

// The catalog tree: sections («Парфюмерия», «Наборы», «Макияж», …) and their groups («Губы»). The
// API sends the nodes in tree order: each section followed by its groups, depth first.

export const KIND_LABELS: Record<CategoryKind, string> = {
  perfume: "Парфюмерия",
  cosmetics: "Косметика",
  accessories: "Аксессуары",
};

/** The shop's tree: only the nodes with active products. */
export function useCategories(): Category[] | undefined {
  return useApi<Category[]>("/categories").data;
}

export function childrenOf<T extends Pick<Category, "id" | "parent_id">>(
  all: T[],
  parentId: number | null,
): T[] {
  return all.filter((c) => c.parent_id === parentId);
}

/** From the section down to this node. */
export function pathOf<T extends Pick<Category, "id" | "parent_id">>(all: T[], id: number): T[] {
  const byId = new Map(all.map((c) => [c.id, c]));
  const path: T[] = [];
  for (
    let node = byId.get(id);
    node;
    node = node.parent_id === null ? undefined : byId.get(node.parent_id)
  ) {
    path.unshift(node);
  }
  return path;
}

/** «Макияж / Губы». */
export function fullName(all: Pick<Category, "id" | "parent_id" | "name">[], id: number): string {
  return pathOf(all, id)
    .map((c) => c.name)
    .join(" / ");
}

/** For a <select>: every node, indented by its depth, in tree order. */
export function categoryOptions(
  all: Pick<Category, "id" | "parent_id" | "name">[],
): { id: number; label: string; depth: number }[] {
  return all.map((c) => {
    const depth = pathOf(all, c.id).length - 1;
    return { id: c.id, label: `${"   ".repeat(depth)}${c.name}`, depth };
  });
}

/**
 * Where a node leads, step by step as on Kaspi: to its groups (`/categories?parent=`) while it has
 * any, else to its products in the catalog.
 */
export function categoryHref(all: Pick<Category, "id" | "parent_id">[], node: Pick<Category, "id">): string {
  return childrenOf(all, node.id).length
    ? `/categories?parent=${node.id}`
    : `/catalog?category_id=${node.id}`;
}

export type SectionOption = { id: number; label: string; depth: number; count: number };

/**
 * The admin's section pickers and filters: only the nodes that have products (a section counts
 * its groups', so their ancestors are in), each as its path with the count, «Парфюмерия / Для неё
 * · 409». `showAll` adds the empty ones (the first product of a new section goes there); the
 * `selected` node is always in, even empty. `hidden` is how many empty nodes were left out.
 */
export function sectionChoices(
  all: Pick<AdminCategory, "id" | "parent_id" | "name" | "product_count">[],
  { showAll = false, selected = null }: { showAll?: boolean; selected?: number | null } = {},
): { options: SectionOption[]; hidden: number } {
  const options: SectionOption[] = [];
  let hidden = 0;
  for (const c of all) {
    if (!showAll && c.product_count === 0 && c.id !== selected) {
      hidden += 1;
      continue;
    }
    const path = pathOf(all, c.id);
    const name = path.map((n) => n.name).join(" / ");
    options.push({
      id: c.id,
      label: c.product_count > 0 ? `${name} · ${c.product_count}` : name,
      depth: path.length - 1,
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

/**
 * The question before «Перенести все товары в…»: the target by its path, without the count, and
 * a warning when the products change kind (perfume fields hide in cosmetics, and so on). The
 * app's `moveQuestion` (mobile/src/lib/section-options.ts) asks the same.
 */
export function moveQuestion(
  all: Pick<AdminCategory, "id" | "parent_id" | "name" | "kind">[],
  { from, to, count }: { from: number; to: number; count: number },
): string {
  const what = `${count} ${plural(count, "товар", "товара", "товаров")}`;
  const kindOf = (id: number) => pathOf(all, id)[0]?.kind;
  const before = kindOf(from);
  const after = kindOf(to);
  const change =
    before && after && before !== after
      ? ` Они станут «${KIND_LABELS[after]}»: поля, которых у этого вида нет, скроются (данные сохранятся).`
      : "";
  return `Перенести ${what} из «${fullName(all, from)}» в «${fullName(all, to)}»?${change}`;
}
