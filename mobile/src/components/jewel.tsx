import Ionicons from "@expo/vector-icons/Ionicons";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { colors, fonts, radius } from "@/theme";

// «Шкатулка» (the jewel box): the home page opens on a compact velvet stage with the search.

/** Opens the catalog with this search, or with the keyboard in its field when there is none. */
export function searchCatalog(text: string) {
  const q = text.trim();
  const at = String(Date.now());
  router.navigate({ pathname: "/catalog", params: q ? { q, at } : { focus: at } });
}

/**
 * Opens the catalog tab on its sections (the tree), as the site's «Все категории» opens
 * /categories. The tab keeps the params of a search opened earlier, so they are cleared here:
 * empty ones are none to the catalog screen.
 */
export function openCatalogSections() {
  router.navigate({ pathname: "/catalog", params: { q: "", at: "", focus: "" } });
}

/**
 * The stage: a compact velvet-into-cherry band with the light logo and the search (what the
 * shop promises is said right below, in the trust row). Its bottom edge is straight: the page
 * scrolls up to it, and rounded corners showed the light background in their gaps over a dark
 * block. `top`: the status bar's room, painted by the stage. `header`: the logo row. The search
 * field opens the search screen (`/search`), which suggests as the shopper types, as on the
 * website.
 */
export function Stage({ top, header }: { top: number; header: ReactNode }) {
  return (
    <LinearGradient
      colors={[colors.deep, colors.velvet, "#7a2136"]}
      locations={[0, 0.7, 1]}
      style={[styles.stage, { paddingTop: top + 6 }]}
    >
      {header}
      <Pressable
        testID="home-search"
        accessibilityRole="search"
        accessibilityLabel="Поиск по аромату или бренду"
        onPress={() => router.push("/search")}
        style={({ pressed }) => [styles.stageSearch, pressed && { opacity: 0.8 }]}
      >
        <Ionicons name="search-outline" size={18} color={colors.champagne} />
        <Text style={styles.stageSearchText} numberOfLines={1}>
          Аромат, бренд или нота
        </Text>
      </Pressable>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  stage: {
    paddingHorizontal: 20,
    paddingBottom: 20,
    gap: 16,
  },
  stageSearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 48,
    paddingHorizontal: 16,
    borderRadius: radius.sm,
    backgroundColor: "rgba(244,237,228,0.10)",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(233,201,190,0.45)",
  },
  stageSearchText: {
    flex: 1,
    fontFamily: fonts.sans,
    fontSize: 16,
    color: colors.onVelvetMuted,
  },
});
