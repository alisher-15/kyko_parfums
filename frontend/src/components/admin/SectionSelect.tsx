"use client";

import { useState } from "react";
import { Field } from "@/components/ui";
import { sectionChoices, showAllLabel } from "@/lib/categories";
import type { AdminCategory } from "@/lib/types";

/**
 * «Раздел» in the product form and the card from a price line: the sections that have products,
 * with their counts («Парфюмерия / Для неё · 409»), and «Показать все разделы» for the first
 * product of an empty one. The chosen section is always listed, even empty.
 */
export function SectionSelect({
  tree,
  value,
  onChange,
  placeholder,
  hint,
  required = false,
}: {
  tree: AdminCategory[] | undefined;
  value: string;
  onChange: (id: string) => void;
  placeholder: string;
  hint?: string;
  required?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const { options, hidden } = tree
    ? sectionChoices(tree, { showAll, selected: value ? Number(value) : null })
    : { options: [], hidden: 0 };
  const empty = tree ? tree.filter((c) => c.product_count === 0).length : 0;
  return (
    <div>
      <Field label="Раздел" hint={hint}>
        <select className="input" aria-label="Раздел" required={required} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{placeholder}</option>
          {options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {(hidden > 0 || showAll) && empty > 0 && (
        <label className="mt-1.5 flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            className="accent-gold"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
          />
          {showAllLabel(empty)}
        </label>
      )}
    </div>
  );
}
