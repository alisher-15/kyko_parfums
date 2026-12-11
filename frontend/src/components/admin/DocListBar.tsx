"use client";

import type { DocFilter } from "@/lib/use-doc-list";

/** The filter of a list of documents: all / drafts / posted, and a search. */
export function DocListBar({
  status,
  onStatus,
  search,
  onSearch,
  placeholder,
  draftLabel = "Черновики",
}: {
  status: DocFilter;
  onStatus: (s: DocFilter) => void;
  search: string;
  onSearch: (q: string) => void;
  placeholder: string;
  draftLabel?: string;
}) {
  const tabs: [DocFilter, string][] = [
    ["", "Все"],
    ["draft", draftLabel],
    ["posted", "Проведённые"],
  ];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <div className="flex gap-1" role="group" aria-label="Какие показать">
        {tabs.map(([value, label]) => (
          <button
            key={value || "all"}
            type="button"
            aria-pressed={status === value}
            className={`chip ${status === value ? "border-ink bg-ink text-white" : "hover:border-ink"}`}
            onClick={() => onStatus(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <input
        type="search"
        className="input max-w-xs flex-1"
        placeholder={placeholder}
        value={search}
        onChange={(e) => onSearch(e.target.value)}
      />
    </div>
  );
}
