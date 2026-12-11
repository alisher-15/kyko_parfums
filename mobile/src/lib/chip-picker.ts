// What a ChipPicker (components/admin/kit.tsx) shows: plain logic, tested by node.

export interface PickerOption<T> {
  value: T;
  label: string;
  /** The text the search looks in, when it isn't the label («Chanel» for «Chanel · 42»). */
  search?: string;
}

/**
 * The options that match the search (case-insensitive, anywhere in the text), the first `limit`
 * of them, and the selected one in front when the search or the limit would hide it, so the
 * choice never drops out of sight. `hidden` is how many matches are left out.
 */
export function pickerShown<T>(
  options: PickerOption<T>[],
  { query = "", selected = null, limit }: { query?: string; selected?: T | null; limit: number },
): { shown: PickerOption<T>[]; matching: number; hidden: number } {
  const needle = query.trim().toLowerCase();
  const matching = needle
    ? options.filter((o) => (o.search ?? o.label).toLowerCase().includes(needle))
    : options;
  const first = matching.slice(0, limit);
  const chosen = selected === null ? undefined : options.find((o) => o.value === selected);
  const shown = chosen && !first.includes(chosen) ? [chosen, ...first] : first;
  return { shown, matching: matching.length, hidden: Math.max(matching.length - limit, 0) };
}
