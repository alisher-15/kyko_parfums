"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { STATUS_COLORS, STATUS_LABELS } from "@/lib/format";
import { photo } from "@/lib/images";
import type { OrderStatus } from "@/lib/types";
import { DropIcon } from "./icons";

const PALETTES = [
  "from-amber-100 to-rose-100",
  "from-stone-100 to-amber-50",
  "from-rose-50 to-violet-100",
  "from-emerald-50 to-sky-100",
  "from-orange-50 to-stone-200",
];

/** Product photo, or an elegant placeholder when the catalog has no photo yet. */
export function ProductImage({
  src,
  alt,
  seed,
  className = "",
  sizes = "(min-width: 768px) 30vw, 50vw",
  eager = false,
}: {
  src: string | null | undefined;
  alt: string;
  seed: number;
  className?: string;
  /** How wide the photo is shown (a CSS sizes list or a fixed width), so the right size loads. */
  sizes?: string | number;
  /** The page's main photo: loaded at once, not when scrolled to. */
  eager?: boolean;
}) {
  if (src) {
    return (
      <img
        {...photo(src, sizes)}
        alt={alt}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : undefined}
        decoding="async"
        className={`h-full w-full object-contain ${className}`}
      />
    );
  }
  return (
    <div
      className={`flex h-full w-full items-center justify-center bg-gradient-to-br ${
        PALETTES[seed % PALETTES.length]
      } ${className}`}
      role="img"
      aria-label={alt}
    >
      <DropIcon width={40} height={40} className="text-gold/60" />
    </div>
  );
}

export function Spinner({ label = "Загрузка…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-sm text-muted">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-line border-t-gold" />
      {label}
    </div>
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {children}
    </div>
  );
}

export function SuccessBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center gap-3 px-6 py-16 text-center">
      <DropIcon width={32} height={32} className="text-gold" />
      <div className="font-serif text-2xl font-semibold">{title}</div>
      {children && <div className="text-sm text-muted">{children}</div>}
    </div>
  );
}

export function StatusBadge({ status }: { status: OrderStatus }) {
  return (
    <span
      className={`inline-flex rounded-full border px-2.5 py-0.5 align-middle font-sans text-xs font-semibold ${STATUS_COLORS[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

export function Pagination({
  page,
  total,
  pageSize,
  onChange,
  href,
}: {
  page: number;
  total: number;
  pageSize: number;
  onChange: (page: number) => void;
  /** The page's own address: the pages become links search engines follow (the storefront's
   *  catalog). A plain click still calls `onChange`; a middle click or Ctrl/⌘ opens the address. */
  href?: (page: number) => string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  const around = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages));
  const list = [...around].sort((a, b) => a - b);
  const go = (target: number, label: ReactNode, className: string, extra: { "aria-current"?: "page"; "aria-label"?: string } = {}, rel?: string) => {
    const disabled = target < 1 || target > pages;
    if (!href) {
      return (
        <button className={className} disabled={disabled} onClick={() => onChange(target)} {...extra}>
          {label}
        </button>
      );
    }
    if (disabled) {
      // A link with nowhere to go (← on the first page): read as a disabled link, not as text.
      return (
        <span
          role="link"
          aria-disabled="true"
          className={`${className} pointer-events-none opacity-50`}
          aria-label={extra["aria-label"]}
        >
          {label}
        </span>
      );
    }
    return (
      <Link
        href={href(target)}
        className={className}
        scroll={false}
        rel={rel}
        // A click is handled in place; no need to load every page shown in advance.
        prefetch={false}
        onClick={(e) => {
          // Let the browser open a new tab or window; a plain click stays in the list as before.
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          onChange(target);
        }}
        {...extra}
      >
        {label}
      </Link>
    );
  };
  return (
    <nav className="mt-8 flex flex-wrap items-center justify-center gap-1" aria-label="Страницы">
      {go(page - 1, "←", "btn btn-outline btn-sm", { "aria-label": "Предыдущая страница" }, "prev")}
      {list.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - list[i - 1] > 1 && <span className="px-1 text-muted">…</span>}
          {go(p, p, `btn btn-sm ${p === page ? "btn-primary" : "btn-outline"}`, {
            "aria-current": p === page ? "page" : undefined,
          })}
        </span>
      ))}
      {go(page + 1, "→", "btn btn-outline btn-sm", { "aria-label": "Следующая страница" }, "next")}
    </nav>
  );
}

export function Breadcrumbs({ items }: { items: { href?: string; label: string }[] }) {
  return (
    <nav className="mb-4 flex flex-wrap items-center gap-1 text-xs text-muted">
      {items.map((it, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span>/</span>}
          {it.href ? (
            <Link href={it.href} className="hover:text-ink">
              {it.label}
            </Link>
          ) : (
            <span className="text-ink">{it.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function QuantityInput({
  value,
  onChange,
  max,
}: {
  value: number;
  onChange: (v: number) => void;
  max?: number;
}) {
  const clamp = (v: number) => Math.max(1, max !== undefined ? Math.min(v, Math.max(max, 1)) : v);
  // What is being typed, while the field has focus: it may be empty on the way from "1" to "5"
  // (clamping each keystroke turned that into "15"). The number is set on blur or Enter.
  const [draft, setDraft] = useState<string | null>(null);
  const commitDraft = () => {
    if (draft === null) return;
    const n = Math.floor(Number(draft));
    if (Number.isFinite(n) && n >= 1 && clamp(n) !== value) onChange(clamp(n));
    setDraft(null);
  };
  return (
    <div className="inline-flex items-center rounded-full border border-line bg-white">
      <button
        type="button"
        className="px-3 py-1.5 text-lg leading-none disabled:opacity-30"
        onClick={() => onChange(clamp(value - 1))}
        disabled={value <= 1}
        aria-label="Меньше"
      >
        −
      </button>
      <input
        type="number"
        min={1}
        max={max}
        aria-label="Количество"
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitDraft();
          }
        }}
        className="w-12 [appearance:textfield] bg-transparent text-center text-sm outline-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      <button
        type="button"
        className="px-3 py-1.5 text-lg leading-none disabled:opacity-30"
        onClick={() => onChange(clamp(value + 1))}
        disabled={max !== undefined && value >= max}
        aria-label="Больше"
      >
        +
      </button>
    </div>
  );
}

export function Field({
  label,
  children,
  hint,
  className = "",
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}
