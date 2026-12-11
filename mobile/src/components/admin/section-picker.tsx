import { useState } from "react";
import { Text, View } from "react-native";
import { Chip } from "@/components/ui";
import type { AdminCategory } from "@/lib/admin-types";
import { sectionChoices, showAllLabel } from "@/lib/categories";
import { colors, fonts } from "@/theme";

/**
 * «Раздел» in the product card and the card from a price line, as on the website
 * (`SectionSelect`): the sections that have products, as their paths with counts («Парфюмерия /
 * Для неё · 409»), and a last chip «Показать все разделы (N пустых)» for the first product of an
 * empty one. The chosen section is always listed, even empty.
 */
export function SectionPicker({
  all,
  value,
  onChange,
  label = "Раздел",
  none,
}: {
  all: AdminCategory[];
  value: number | null;
  onChange: (id: number | null) => void;
  label?: string;
  /** A first chip for «no section» (the server's default), when there is one. */
  none?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const { options, hidden } = sectionChoices(all, { showAll, selected: value });
  const empty = all.filter((c) => c.product_count === 0).length;
  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          fontFamily: fonts.sansSemi,
          fontSize: 12,
          letterSpacing: 0.4,
          color: colors.muted,
        }}
      >
        {label}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {none && <Chip label={none} active={value === null} onPress={() => onChange(null)} />}
        {options.map((o) => (
          <Chip key={o.id} label={o.label} active={o.id === value} onPress={() => onChange(o.id)} />
        ))}
        {(hidden > 0 || showAll) && empty > 0 && (
          <Chip
            label={showAll ? "Только с товарами" : showAllLabel(empty)}
            onPress={() => setShowAll(!showAll)}
            style={{ borderStyle: "dashed" }}
          />
        )}
      </View>
    </View>
  );
}
