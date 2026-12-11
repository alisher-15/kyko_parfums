import { useLocalSearchParams, useNavigation } from "expo-router";
import { useCallback, useEffect } from "react";
import { CatalogView } from "@/components/catalog";
import { CatalogTree } from "@/components/catalog-tree";

type Listen = (event: "tabPress", fn: (e: { defaultPrevented?: boolean }) => void) => () => void;
type Params = { q?: string; at?: string; focus?: string };
type Nav = {
  isFocused(): boolean;
  getParent(): Nav | undefined;
  addListener: Listen;
  setParams(params: Params): void;
};

/**
 * The catalog tab. On its own it shows the catalog's sections (components/catalog-tree.tsx).
 * The home screen's search opens it with `q` and `at`: a new `at` starts the product grid
 * afresh with that search (the same words typed again run again); its search icon opens it with
 * `focus`, to open the keyboard in the grid's field. From the grid, «Все разделы» clears them
 * and the sections are back, and so does tapping «Каталог» in the tab bar again, as in shops'
 * apps: a tap on the tab one is already in goes back to its start. A product opened on top is
 * closed first (the stack's own pop to the top), so it takes a second tap; coming to the tab
 * from another one keeps the search.
 */
export default function CatalogScreen() {
  const { q, at, focus } = useLocalSearchParams<Params>();
  const grid = Boolean(q || at || focus);
  const navigation = useNavigation() as unknown as Nav;
  // This screen's own params, whichever screen is on top.
  const allSections = useCallback(
    () => navigation.setParams({ q: undefined, at: undefined, focus: undefined }),
    [navigation],
  );

  useEffect(() => {
    if (!grid) return;
    // The tab bar's press reaches the tab's screen, one navigator up (as useScrollToTop listens).
    const onTabPress = (e: { defaultPrevented?: boolean }) => {
      // Read now: switching to this tab from another one makes it focused a moment later.
      const focused = navigation.isFocused();
      requestAnimationFrame(() => {
        if (focused && !e.defaultPrevented) allSections();
      });
    };
    const stop: (() => void)[] = [];
    for (let nav: Nav | undefined = navigation; nav; nav = nav.getParent())
      stop.push(nav.addListener("tabPress", onTabPress));
    return () => stop.forEach((off) => off());
  }, [grid, navigation, allSections]);

  if (!grid) return <CatalogTree />;
  return (
    <CatalogView key={at ?? "catalog"} query={q} focusKey={focus} onAllSections={allSections} />
  );
}
