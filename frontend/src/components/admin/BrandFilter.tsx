"use client";

import { useId, useRef, useState, type MouseEvent } from "react";
import { brandChoices, brandMatches, type BrandOption } from "@/lib/brand-options";
import type { Brand } from "@/lib/types";

/**
 * «Бренд» in the products list's filters: hundreds of brands from the price lists, so a search
 * field rather than a long list. It offers only the brands that have products, with their counts
 * («Chanel · 42»), the most products first, the first ten matches; the chosen brand shows in the
 * field with a × that clears it. The app's filter sheet (ChipPicker) does the same.
 */
export function BrandFilter({
  brands,
  value,
  onChange,
}: {
  brands: Brand[] | undefined;
  /** The chosen brand's id, "" for all brands (the URL's brand_id). */
  value: string;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const selectedId = Number(value) || null;
  const options = brands ? brandChoices(brands, { selected: selectedId }) : [];
  const selected = options.find((o) => o.id === selectedId);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Where the pointer was when the list last opened (its first hover), so a list that opens under
  // a resting mouse doesn't make that row active: only a real move does. Otherwise Enter right
  // after focusing would pick the row under the cursor («Все бренды») instead of the chosen brand.
  const restingAt = useRef<[number, number] | null>(null);
  const { shown, matching, hidden } = brandMatches(options, { query, selected: selectedId });
  // «Все бренды» heads the list until something is typed.
  const items: (BrandOption | null)[] = query.trim() ? shown : [null, ...shown];

  // On opening, the chosen brand is the active row, so Enter right away keeps it.
  const openList = () => {
    if (open) return;
    setOpen(true);
    setActive(Math.max(0, items.findIndex((o) => (o ? o.id === selectedId : selectedId === null))));
  };
  const close = () => {
    restingAt.current = null;
    setOpen(false);
    setQuery("");
    setActive(0);
  };
  const hover = (e: MouseEvent, i: number) => {
    // The last pointer position: a move event with the pointer where it was (sent when the list
    // re-renders under a resting mouse) never takes the active row from the keyboard.
    const at = restingAt.current;
    restingAt.current = [e.screenX, e.screenY];
    if (at && (at[0] !== e.screenX || at[1] !== e.screenY)) setActive(i);
  };
  const pick = (option: BrandOption | null) => {
    onChange(option ? String(option.id) : "");
    close();
    input.current?.blur();
  };

  return (
    <div className="relative w-full sm:w-64">
      <input
        ref={input}
        className={`input ${value ? "pr-10" : ""}`}
        role="combobox"
        aria-label="Бренд"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && items.length ? `${id}-${active}` : undefined}
        autoComplete="off"
        placeholder={selected ? selected.label : "Все бренды"}
        value={open ? query : (selected?.label ?? "")}
        onFocus={openList}
        onClick={openList}
        onBlur={close}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            openList();
            setActive((i) => Math.min(i + 1, items.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && open && items.length) {
            e.preventDefault();
            pick(items[Math.min(active, items.length - 1)]);
          } else if (e.key === "Escape") {
            close();
            e.currentTarget.blur();
          }
        }}
      />
      {value && !open && (
        <button
          type="button"
          className={
            "absolute top-1/2 right-1 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded text-lg leading-none text-muted hover:text-ink"
          }
          aria-label="Сбросить бренд"
          title="Все бренды"
          onClick={() => pick(null)}
        >
          ×
        </button>
      )}
      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Бренды"
          className="card absolute z-20 mt-1 max-h-80 w-full overflow-auto py-1 text-sm shadow-lg sm:w-72"
        >
          {items.map((option, i) => (
            <li
              key={option?.id ?? "all"}
              id={`${id}-${i}`}
              role="option"
              aria-label={option ? option.label : "Все бренды"}
              aria-selected={option ? option.id === selectedId : !value}
              className={`flex cursor-pointer justify-between gap-3 px-3 py-1.5 ${
                i === active ? "bg-gold-soft" : ""
              } ${(option ? option.id === selectedId : !value) ? "font-semibold" : ""}`}
              // Before the input's blur, which would close the list first.
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={(e) => hover(e, i)}
              onClick={() => pick(option)}
            >
              {option ? (
                <>
                  <span className="truncate">{option.name}</span>
                  {option.count > 0 && <span className="text-muted">{option.count}</span>}
                </>
              ) : (
                "Все бренды"
              )}
            </li>
          ))}
          {query.trim() && matching === 0 && (
            <li role="presentation" className="px-3 py-1.5 text-muted">
              Ничего не найдено
            </li>
          )}
          {hidden > 0 && (
            <li role="presentation" className="px-3 py-1.5 text-xs text-muted">
              Ещё {hidden} — уточните поиск
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
