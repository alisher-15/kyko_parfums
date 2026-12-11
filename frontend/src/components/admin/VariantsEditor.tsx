"use client";

import { useState } from "react";
import { ErrorBox } from "@/components/ui";
import { api } from "@/lib/api";
import { CURRENCY, dayMonth, money, volumeLabel } from "@/lib/format";
import type {
  AdminVariant,
  CategoryKind,
  PricingSettings,
  Supplier,
  VariantSupplierPrice,
} from "@/lib/types";
import { useApi } from "@/lib/use-api";
import { BarcodeList } from "./BarcodeList";
import { ImageUpload } from "./ImageUpload";

type Row = {
  volume_ml: string;
  option: string;
  is_tester: boolean;
  is_decant: boolean;
  sku: string;
  stock: string;
  retail_price: string;
  wholesale_price: string;
  bulk_price: string;
  cost_price: string;
  photo_url: string | null;
  is_active: boolean;
};

const EMPTY: Row = {
  volume_ml: "",
  option: "",
  is_tester: false,
  is_decant: false,
  sku: "",
  stock: "0",
  retail_price: "",
  wholesale_price: "",
  bulk_price: "",
  cost_price: "",
  photo_url: null,
  is_active: true,
};

function toRow(v: AdminVariant): Row {
  const s = (n: number | null) => (n === null ? "" : String(n));
  return {
    volume_ml: v.volume_ml === null ? "" : String(v.volume_ml),
    option: v.option ?? "",
    is_tester: v.is_tester,
    is_decant: v.is_decant ?? false,
    sku: v.sku ?? "",
    stock: String(v.stock),
    retail_price: String(v.retail_price),
    wholesale_price: s(v.wholesale_price),
    bulk_price: s(v.bulk_price),
    cost_price: s(v.cost_price),
    photo_url: v.photo_url,
    is_active: v.is_active,
  };
}

function toBody(r: Row) {
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
  return {
    volume_ml: num(r.volume_ml),
    option: r.option.trim(),
    is_tester: r.is_tester,
    is_decant: r.is_decant,
    sku: r.sku.trim() || null,
    stock: Number(r.stock || 0),
    retail_price: num(r.retail_price),
    wholesale_price: num(r.wholesale_price),
    bulk_price: num(r.bulk_price),
    cost_price: num(r.cost_price),
    photo_url: r.photo_url,
    is_active: r.is_active,
  };
}

/**
 * A saved volume sends its stock only when the owner changed it, with the stock the form was
 * opened with: an order placed meanwhile keeps its deduction (the server answers 409 instead of
 * overwriting it), and a volume in the minus (owed to customers) can be repriced.
 */
function editBody(r: Row, openedStock: number, stockNote: string) {
  const { stock, ...rest } = toBody(r);
  if (stock === openedStock) return rest;
  return {
    ...rest,
    stock,
    stock_expected: openedStock,
    stock_note: stockNote || null,
  };
}

/**
 * Why customers don't see a saved decant (it is the shop's switch, the row's tick and a price),
 * or null when they do. `shown` is the switch «Показывать распивы» in the settings (undefined
 * until it has loaded).
 */
function decantHint(r: Row, shown: boolean | undefined): string | null {
  if (!r.is_decant) return null;
  const price = Number(r.retail_price.replace(",", "."));
  if (!r.is_active) return "Покупателям не виден: не отмечено «Показывать на сайте».";
  if (!(price > 0)) return "Покупателям не виден: не задана цена.";
  if (shown === false)
    return "Покупателям не виден: выключен общий переключатель «Показывать распивы» (Настройки).";
  return null;
}

/** What deleting a volume does, said truthfully: one with stock or history is refused (409). */
function deleteQuestion(what: string): string {
  return (
    `Удалить ${what ? `вариант «${what}»` : "вариант"} насовсем? Удалить можно только вариант без остатка ` +
    "и без истории (продаж, приёмок, пересчётов, движений склада); такой вариант скрывают: " +
    "отключите у него «Показывать на сайте»."
  );
}

const percent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

/** "Наценка: розница 60% · опт 30% · кр. опт 20%" — what the volume remembers on saving. */
function markupText(r: Row): string | null {
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
  const cost = num(r.cost_price);
  if (!cost || cost <= 0) return null;
  const parts = (
    [
      ["розница", r.retail_price],
      ["опт", r.wholesale_price],
      ["кр. опт", r.bulk_price],
    ] as const
  ).flatMap(([label, value]) => {
    const price = num(value);
    return price && price > 0 ? [`${label} ${percent.format((price / cost - 1) * 100)}%`] : [];
  });
  return parts.length ? `Наценка: ${parts.join(" · ")}` : null;
}

/** The volume's price at each supplier; the cheapest is green when there are several. */
/** Every supplier's price of the volume, «—» where a supplier has none; the lowest is green. */
function SupplierCosts({ suppliers, prices }: { suppliers: Supplier[]; prices: VariantSupplierPrice[] }) {
  if (!suppliers.length) return null;
  const lowest = Math.min(...prices.map((p) => p.price));
  return (
    <div className="w-full text-xs xl:w-auto xl:self-end xl:pb-3">
      {suppliers.map((s, i) => {
        const p = prices.find((x) => x.supplier_id === s.id);
        return (
          <span key={s.id} title={p && `${p.line} · прайс от ${dayMonth(p.updated_at.slice(0, 10))}`}>
            {i > 0 && <span className="text-muted"> · </span>}
            <span className="text-muted">{s.name}: </span>
            {p ? (
              <>
                <b className={prices.length > 1 && p.price === lowest ? "text-emerald-700" : ""}>{money(p.price)}</b>
                {!p.latest && <span className="text-muted"> (нет в последнем прайсе)</span>}
              </>
            ) : (
              <span className="text-muted">—</span>
            )}
          </span>
        );
      })}
    </div>
  );
}

// Desktop (xl+) lays each volume out as one table-like row; smaller screens get a card per volume.
// The columns fit the card at 1280 px with the sidebar (about 950 px): wider ones pushed «Сохранить»,
// «×» and «Камера» out of it.
const GRID =
  "xl:grid xl:grid-cols-[96px_minmax(72px,1.2fr)_52px_56px_minmax(72px,1fr)_72px_repeat(3,minmax(84px,1fr))_48px_136px] xl:items-center xl:gap-2";

/** Which fields a variant has, by the product's kind (the server checks the same:
 * categories.check_variant). Perfumes: a volume, testers. Cosmetics: a volume and/or an option
 * («02», «10 г»), testers. Accessories: an option («Чёрная»), no volume, no testers. */
function fieldsOf(kind: CategoryKind) {
  return {
    volume: kind !== "accessories",
    volumeRequired: kind === "perfume",
    option: kind !== "perfume",
    tester: kind !== "accessories",
    decant: kind === "perfume",
  };
}

/** The column title: «Объём, мл», «Вариант» or both. */
function variantTitle(kind: CategoryKind): string {
  return kind === "perfume" ? "Объём, мл" : kind === "accessories" ? "Вариант" : "Объём / вариант";
}

/**
 * Inline editor for volumes: each volume has its own stock and three price tiers. A tester is a
 * volume of its own (the "Тестер" box): its prices, stock and barcodes are separate from the bottle.
 */
export function VariantsEditor({
  productId,
  kind = "perfume",
  variants,
  onChanged,
}: {
  productId: number;
  kind?: CategoryKind;
  variants: AdminVariant[];
  onChanged: () => void;
}) {
  const fields = fieldsOf(kind);
  const [error, setError] = useState<string | null>(null);
  const { data: suppliers } = useApi<Supplier[]>("/admin/suppliers");
  const { data: pricing } = useApi<PricingSettings>(
    variants.some((v) => v.is_decant) ? "/admin/settings/pricing" : null,
  );
  const { data: supplierPrices } = useApi<VariantSupplierPrice[]>(
    `/admin/products/${productId}/supplier-prices`,
  );
  return (
    <div className="card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-2xl font-semibold">
          {kind === "perfume" ? "Объёмы, цены и остатки" : "Варианты, цены и остатки"}
        </h2>
        <span className="text-xs text-muted">
          Пустая оптовая / крупнооптовая цена = берётся цена уровнем выше
        </span>
      </div>
      {error && (
        <div className="mb-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
      )}
      <div
        className={`hidden border-b border-line pb-2 text-xs font-semibold tracking-wide text-muted uppercase ${GRID}`}
      >
        <span>Фото</span>
        <span>{variantTitle(kind)}</span>
        <span>{fields.tester ? "Тестер" : ""}</span>
        <span>{fields.decant ? "Распив" : ""}</span>
        <span>Артикул</span>
        <span>Остаток</span>
        <span>Розница, {CURRENCY}</span>
        <span>Опт, {CURRENCY}</span>
        <span>Кр. опт, {CURRENCY}</span>
        <span>На сайте</span>
        <span></span>
      </div>
      <div className="space-y-3 xl:space-y-0">
        {variants.map((v) => (
          <VariantRow
            key={v.id}
            kind={kind}
            initial={toRow(v)}
            seed={v.id}
            decantsShown={pricing?.show_decants}
            extra={
              <>
                <SupplierCosts
                  suppliers={suppliers ?? []}
                  prices={(supplierPrices ?? []).filter((p) => p.variant_id === v.id)}
                />
                <BarcodeList variantId={v.id} barcodes={v.barcodes} onChanged={onChanged} />
              </>
            }
            onSave={async (row, stockNote, openedStock) => {
              await api(`/admin/variants/${v.id}`, {
                method: "PATCH",
                body: editBody(row, Number(openedStock || 0), stockNote),
              });
              onChanged();
            }}
            onDelete={async () => {
              const what = volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant);
              if (!confirm(deleteQuestion(what))) return;
              await api(`/admin/variants/${v.id}`, { method: "DELETE" });
              onChanged();
            }}
            onError={setError}
          />
        ))}
        <VariantRow
          key="new"
          kind={kind}
          initial={EMPTY}
          seed={0}
          isNew
          onSave={async (row) => {
            await api(`/admin/products/${productId}/variants`, { body: toBody(row) });
            onChanged();
          }}
          onError={setError}
        />
      </div>
    </div>
  );
}

function VariantRow({
  kind,
  initial,
  seed,
  isNew = false,
  extra,
  decantsShown,
  onSave,
  onDelete,
  onError,
}: {
  decantsShown?: boolean;
  kind: CategoryKind;
  initial: Row;
  seed: number;
  isNew?: boolean;
  extra?: React.ReactNode;
  onSave: (row: Row, stockNote: string, openedStock: string) => Promise<void>;
  onDelete?: () => Promise<void>;
  onError: (msg: string | null) => void;
}) {
  const [row, setRow] = useState<Row>(initial);
  const fields = fieldsOf(kind);
  // The stock the field was last in step with the server at. While the owner hasn't touched the
  // field, it follows the server (an order or a receipt moved the stock after a reload).
  const [opened, setOpened] = useState(initial.stock);
  if (initial.stock !== opened && row.stock === opened) {
    setOpened(initial.stock);
    setRow({ ...row, stock: initial.stock });
  }
  const [stockNote, setStockNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Why the server refused to delete this volume, shown under it.
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const stockChanged = !isNew && row.stock !== opened;
  const markup = markupText(row);
  const dirty = JSON.stringify(row) !== JSON.stringify(initial);

  const set = (key: keyof Row) => (e: { target: { value: string } }) =>
    setRow({ ...row, [key]: e.target.value });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    onError(null);
    setDeleteError(null);
    try {
      await fn();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // The label is shown on cards (phones/tablets) and hidden in the desktop row, which has a header.
  const field = (
    label: string,
    key: keyof Row,
    opts: { required?: boolean; numeric?: boolean; placeholder?: string } = {},
  ) => (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] font-semibold tracking-wide text-muted uppercase xl:hidden">
        {label}
      </span>
      <input
        className="input"
        inputMode={opts.numeric === false ? "text" : "decimal"}
        required={opts.required}
        placeholder={opts.placeholder}
        aria-label={label}
        value={row[key] as string}
        onChange={set(key)}
      />
    </label>
  );
  // A new variant can be added once it has what its kind needs and a retail price.
  const ready = (!fields.volumeRequired || row.volume_ml.trim() !== "") && row.retail_price.trim() !== "";

  return (
    <div
      className={`rounded-xl border border-line p-3 xl:rounded-none xl:border-0 xl:border-b xl:px-0 xl:py-2 ${
        isNew ? "bg-cream/60 xl:bg-cream/60" : ""
      } ${GRID}`}
    >
      {isNew && (
        <div className="mb-2 text-sm font-semibold xl:hidden">
          {kind === "perfume" ? "Добавить объём" : "Добавить вариант"}
        </div>
      )}
      <div className="mb-3 xl:mb-0">
        <ImageUpload
          compact
          seed={seed}
          value={row.photo_url}
          onChange={(url) => setRow({ ...row, photo_url: url })}
        />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:contents">
        <div className={`grid min-w-0 gap-2 ${fields.volume && fields.option ? "grid-cols-2 xl:grid-cols-[64px_1fr]" : ""}`}>
          {fields.volume && field("Объём, мл", "volume_ml", { required: fields.volumeRequired })}
          {fields.option &&
            field("Вариант", "option", {
              numeric: false,
              placeholder: kind === "accessories" ? "Чёрная, большая…" : "Оттенок, 10 г…",
            })}
        </div>
        {fields.tester ? (
          <label className="flex items-center gap-2 self-end pb-2.5 text-sm xl:justify-center xl:self-auto xl:pb-0">
            <input
              type="checkbox"
              className="accent-gold"
              checked={row.is_tester}
              onChange={(e) => setRow({ ...row, is_tester: e.target.checked, is_decant: e.target.checked ? false : row.is_decant })}
              aria-label="Тестер"
            />
            <span className="xl:hidden">Тестер</span>
          </label>
        ) : (
          <span className="hidden xl:block" />
        )}
        {fields.decant ? (
          <label className="flex items-center gap-2 self-end pb-2.5 text-sm xl:justify-center xl:self-auto xl:pb-0">
            <input
              type="checkbox"
              className="accent-gold"
              checked={row.is_decant}
              onChange={(e) => setRow({ ...row, is_decant: e.target.checked, is_tester: e.target.checked ? false : row.is_tester })}
              aria-label="Распив"
            />
            <span className="xl:hidden">Распив</span>
          </label>
        ) : (
          <span className="hidden xl:block" />
        )}
        {field("Артикул", "sku", { numeric: false })}
        {field("Остаток, шт.", "stock")}
        {field(`Розница, ${CURRENCY}`, "retail_price", { required: true })}
        {field(`Опт, ${CURRENCY}`, "wholesale_price")}
        {field(`Кр. опт, ${CURRENCY}`, "bulk_price")}
        {/* Phones and tablets: next to the prices, above "Save". Desktop: in the row below. */}
        <div className="xl:hidden">{field(`Себестоимость, ${CURRENCY}`, "cost_price")}</div>
      </div>
      {stockChanged && (
        <label className="mt-2 block xl:col-span-full xl:mt-1">
          <span className="text-xs text-muted">
            Остаток {opened} → {row.stock || 0}. Причина (попадёт в журнал склада). Приход
            от поставщика удобнее оформлять через «Приёмку»:
          </span>
          <input
            className="input mt-1"
            placeholder="Списание брака, пересчёт…"
            value={stockNote}
            onChange={(e) => setStockNote(e.target.value)}
          />
        </label>
      )}
      <label className="mt-3 flex items-center gap-2 text-sm xl:mt-0 xl:justify-center">
        <input
          type="checkbox"
          className="accent-gold"
          checked={row.is_active}
          onChange={(e) => setRow({ ...row, is_active: e.target.checked })}
          aria-label="Показывать на сайте"
        />
        <span className="xl:hidden">Показывать на сайте</span>
      </label>
      <div className="mt-3 flex gap-2 xl:mt-0">
        {isNew ? (
          <button
            type="button"
            className="btn btn-gold btn-sm flex-1 xl:flex-none"
            disabled={busy || !ready}
            onClick={() =>
              run(async () => {
                await onSave(row, "", opened);
                // The form for the next variant starts empty at once, not when the list reloads:
                // what is typed into it meanwhile must not be thrown away by a remount.
                setRow(initial);
              })
            }
          >
            Добавить
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm flex-1 xl:flex-none"
              disabled={busy || !dirty}
              onClick={() =>
                run(async () => {
                  await onSave(row, stockNote, opened);
                  setStockNote("");
                })
              }
            >
              Сохранить
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy}
              onClick={async () => {
                if (!onDelete) return;
                setBusy(true);
                setDeleteError(null);
                onError(null);
                try {
                  await onDelete();
                } catch (err) {
                  setDeleteError(err instanceof Error ? err.message : String(err));
                } finally {
                  setBusy(false);
                }
              }}
              title="Удалить вариант"
            >
              <span className="xl:hidden">Удалить</span>
              <span className="hidden xl:inline">✕</span>
            </button>
          </>
        )}
      </div>
      {deleteError && (
        <div className="mt-2 xl:col-span-full">
          <ErrorBox>{deleteError}</ErrorBox>
        </div>
      )}
      {!isNew && !dirty && decantHint(row, decantsShown) && (
        <p className="mt-2 text-xs text-amber-700 xl:col-span-full">
          {decantHint(row, decantsShown)}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-start gap-3 xl:col-span-full xl:mt-1 xl:pb-1">
        <label className="hidden w-40 shrink-0 xl:block">
          <span className="mb-1 block text-[11px] font-semibold tracking-wide text-muted uppercase">
            Себестоимость, {CURRENCY}
          </span>
          <input
            className="input"
            inputMode="decimal"
            placeholder="не указана"
            value={row.cost_price}
            onChange={set("cost_price")}
          />
        </label>
        {markup && (
          <div className="w-full text-xs text-muted xl:w-auto xl:self-end xl:pb-3" title="Наценка на себестоимость">
            {markup}
          </div>
        )}
        {extra}
      </div>
    </div>
  );
}
