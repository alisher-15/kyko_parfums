import { useState } from "react";
import { View } from "react-native";
import { ChipPicker } from "@/components/admin/kit";
import { Chip } from "@/components/ui";
import type { AdminCategory } from "@/lib/admin-types";
import { sectionCascade, showAllLabel } from "@/lib/section-options";

const LEVEL_LABELS = ["Раздел", "Группа", "Вид"];
const LEVEL_NONE = [undefined, "Весь раздел", "Вся группа"];

/**
 * «Раздел» in the product card and the card from a price line: step by step, the section, then
 * its group, then the group's kind, as chips with their counts («Для неё · 409»). Each step
 * lists only the nodes with products (the product's own node always) and, when some are empty,
 * a chip «Показать все разделы (N пустых)» for the first product of a new one. The website's
 * `SectionSelect` is one select with the same nodes.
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
  // The levels whose empty nodes are shown, by their parent (null: the sections).
  const [showEmpty, setShowEmpty] = useState<(number | null)[]>([]);
  const levels = sectionCascade(all, { value, showEmpty });
  return (
    <View style={{ gap: 12 }}>
      {levels.map((level, depth) => {
        const open = showEmpty.includes(level.parentId);
        return (
          <View key={level.parentId ?? "root"} style={{ gap: 6 }}>
            <ChipPicker
              label={depth === 0 ? label : LEVEL_LABELS[depth]}
              value={level.selected}
              allowNone={depth === 0 ? none : LEVEL_NONE[depth]}
              options={level.options.map((o) => ({ value: o.id, label: o.label, search: o.name }))}
              onChange={(id) => {
                if (id !== null) onChange(id);
                // «Весь раздел» / «Вся группа»: the level above; «По умолчанию»: none.
                else onChange(level.parentId);
              }}
            />
            {(level.hidden > 0 || open) && (
              <View style={{ flexDirection: "row" }}>
                <Chip
                  label={open ? "Только с товарами" : showAllLabel(level.hidden)}
                  onPress={() =>
                    setShowEmpty(
                      open
                        ? showEmpty.filter((p) => p !== level.parentId)
                        : [...showEmpty, level.parentId],
                    )
                  }
                  style={{ borderStyle: "dashed" }}
                />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}
