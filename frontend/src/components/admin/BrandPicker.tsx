"use client";

import { useId, useState } from "react";
import { api } from "@/lib/api";
import type { Brand } from "@/lib/types";

/** A brand by its name, case and spaces ignored («dior» is «Dior»). */
export function sameBrand(a: string, b: string): boolean {
  const fold = (s: string) => s.trim().replace(/\s+/g, " ").toLocaleLowerCase("ru");
  return fold(a) === fold(b);
}

/**
 * The product form's brand: a search over the shop's brands, and «+ Создать бренд «X»» when none
 * is called what was typed (POST /admin/brands; a brand of that name, whatever its case, is picked
 * instead of being made twice).
 */
export function BrandPicker({
  brands,
  value,
  onChange,
  onCreated,
}: {
  brands: Brand[];
  value: string;
  onChange: (id: string) => void;
  /** A brand was made: the caller reloads its list. */
  onCreated: (brand: Brand) => void;
}) {
  const current = brands.find((b) => String(b.id) === value);
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const shown = text ?? current?.name ?? "";
  const q = shown.trim().toLocaleLowerCase("ru");
  const matches = (q ? brands.filter((b) => b.name.toLocaleLowerCase("ru").includes(q)) : brands).slice(0, 30);
  const exact = brands.find((b) => sameBrand(b.name, shown));

  const pick = (b: Brand) => {
    onChange(String(b.id));
    setText(null);
    setOpen(false);
    setError(null);
  };

  const create = async () => {
    const name = shown.trim().replace(/\s+/g, " ");
    if (!name) return;
    if (exact) return pick(exact);
    setBusy(true);
    setError(null);
    try {
      const made = await api<Brand>("/admin/brands", { body: { name } });
      onCreated(made);
      pick(made);
    } catch (err) {
      // Made meanwhile (another tab, an import): the brand of that name is taken instead.
      const found = await api<Brand[]>("/admin/brands", { query: { q: name } }).catch(() => []);
      const same = found.find((b) => sameBrand(b.name, name));
      if (same) {
        onCreated(same);
        pick(same);
      } else setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <input
        className="input"
        role="combobox"
        aria-label="Бренд"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder="Начните вводить бренд"
        value={shown}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          // A name typed by hand is a brand only once picked from the list.
          const found = brands.find((b) => sameBrand(b.name, e.target.value));
          onChange(found ? String(found.id) : "");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (exact) pick(exact);
            else if (matches.length === 1) pick(matches[0]);
          } else if (e.key === "Escape") setOpen(false);
        }}
      />
      {open && (matches.length > 0 || (q && !exact)) && (
        <ul
          id={listId}
          role="listbox"
          className="card absolute z-30 mt-1 max-h-72 w-full overflow-y-auto p-1 shadow-lg"
        >
          {matches.map((b) => (
            <li
              key={b.id}
              role="option"
              aria-selected={String(b.id) === value}
              className="cursor-pointer rounded px-2 py-1.5 text-sm hover:bg-cream"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(b);
              }}
            >
              {b.name}
            </li>
          ))}
          {q && !exact && (
            <li
              role="option"
              aria-selected={false}
              className="cursor-pointer rounded px-2 py-1.5 text-sm font-semibold text-gold-dark hover:bg-cream"
              onMouseDown={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              {busy ? "Создаём…" : `+ Создать бренд «${shown.trim()}»`}
            </li>
          )}
        </ul>
      )}
      {error && <div className="mt-1 text-xs text-red-700">{error}</div>}
    </div>
  );
}
