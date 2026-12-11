import { router, useLocalSearchParams } from "expo-router";
import { CatalogView } from "@/components/catalog";
import { CatalogTree } from "@/components/catalog-tree";

/**
 * The catalog tab. On its own it shows the catalog's sections (components/catalog-tree.tsx).
 * The home screen's search opens it with `q` and `at`: a new `at` starts the product grid
 * afresh with that search (the same words typed again run again); its search icon opens it with
 * `focus`, to open the keyboard in the grid's field. From the grid, «Все разделы» clears them
 * and the sections are back.
 */
export default function CatalogScreen() {
  const { q, at, focus } = useLocalSearchParams<{ q?: string; at?: string; focus?: string }>();
  if (!q && !at && !focus) return <CatalogTree />;
  return (
    <CatalogView
      key={at ?? "catalog"}
      query={q}
      focusKey={focus}
      onAllSections={() => router.setParams({ q: undefined, at: undefined, focus: undefined })}
    />
  );
}
