"use client";

import { useEffect, useRef, useState } from "react";
import { ErrorBox, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import {
  bottleFor,
  decantPrice,
  loadTesterDiscount,
  parseNumber,
  saveMultiplier,
  useStoredMultiplier,
  saveTesterDiscount,
  suggestedPerMl,
  testerPrice,
} from "@/lib/decant-prices";
import { CURRENCY, dayMonth, money, volumeLabel } from "@/lib/format";
import type {
  AdminVariant,
  CategoryKind,
  DecantPricesResult,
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
 * A saved volume sends only the fields the owner changed (against `base`, what the server had
 * when the row was last in step with it), so a price set meanwhile by «Цены распивов» or a price
 * list is never written back from a stale row. Its stock goes only when the owner changed it,
 * with the stock the form was opened with: an order placed meanwhile keeps its deduction (the
 * server answers 409 instead of overwriting it), and a volume in the minus can be repriced.
 */
function editBody(r: Row, base: Row, openedStock: number, stockNote: string) {
  const { stock, ...rest } = toBody(r);
  const { stock: _baseStock, ...old } = toBody(base); // eslint-disable-line @typescript-eslint/no-unused-vars
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (JSON.stringify(value) !== JSON.stringify(old[key as keyof typeof old])) body[key] = value;
  }
  if (stock === openedStock) return body;
  return {
    ...body,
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
  onDirtyChange,
}: {
  productId: number;
  kind?: CategoryKind;
  variants: AdminVariant[];
  onChanged: () => void;
  /** How many saved volumes have unsaved edits (the page's leave guard). */
  onDirtyChange?: (count: number) => void;
}) {
  const fields = fieldsOf(kind);
  const [error, setError] = useState<string | null>(null);
  // «Сохранить всё»: each edited row hands its save here (null when it has nothing to save).
  const savers = useRef(new Map<number, () => Promise<void>>());
  const [dirtyIds, setDirtyIds] = useState<number[]>([]);
  const [savingAll, setSavingAll] = useState(false);
  const markDirty = (id: number, save: (() => Promise<void>) | null) => {
    if (save) savers.current.set(id, save);
    else savers.current.delete(id);
    const ids = [...savers.current.keys()].sort((a, b) => a - b);
    setDirtyIds((old) => (old.join(",") === ids.join(",") ? old : ids));
  };
  useEffect(() => onDirtyChange?.(dirtyIds.length), [dirtyIds.length, onDirtyChange]);
  const saveAll = async () => {
    setSavingAll(true);
    setError(null);
    const failed: string[] = [];
    for (const v of variants) {
      const save = savers.current.get(v.id);
      if (!save) continue;
      try {
        await save();
      } catch (err) {
        const what = volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant) || "вариант";
        failed.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    setSavingAll(false);
    if (failed.length) setError(`Не сохранено — ${failed.join("; ")}`);
    onChanged();
  };
  const testerOf = (v: AdminVariant) =>
    variants.some(
      (t) => t.is_tester && t.volume_ml === v.volume_ml && (t.option ?? "") === (v.option ?? ""),
    );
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
        {dirtyIds.length > 0 && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={savingAll}
            onClick={() => void saveAll()}
          >
            {savingAll ? "Сохраняем…" : `Сохранить всё (${dirtyIds.length})`}
          </button>
        )}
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
            register={(save) => markDirty(v.id, save)}
            patch={(row, base, stockNote, openedStock) =>
              api<AdminVariant>(`/admin/variants/${v.id}`, {
                method: "PATCH",
                body: editBody(row, base, Number(openedStock || 0), stockNote),
              })
            }
            tester={
              fields.tester && !v.is_tester && !v.is_decant && v.volume_ml && !testerOf(v) ? (
                <AddTester productId={productId} bottle={v} onCreated={onChanged} />
              ) : undefined
            }
            extra={
              <>
                <SupplierCosts
                  suppliers={suppliers ?? []}
                  prices={(supplierPrices ?? []).filter((p) => p.variant_id === v.id)}
                />
                <BarcodeList variantId={v.id} barcodes={v.barcodes} onChanged={onChanged} />
              </>
            }
            onSave={async (row, base, stockNote, openedStock) => {
              const saved = await api<AdminVariant>(`/admin/variants/${v.id}`, {
                method: "PATCH",
                body: editBody(row, base, Number(openedStock || 0), stockNote),
              });
              onChanged();
              return saved;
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
      {fields.decant && variants.some((v) => v.is_decant && v.volume_ml) && (
        <DecantPrices productId={productId} variants={variants} onSaved={onChanged} />
      )}
    </div>
  );
}

/**
 * «Цены распивов»: «₸ за мл» (suggested from the largest priced bottle × the multiplier the owner
 * used last on this device), the price of each decant size, and one «Сохранить и показать» that
 * sets them and ticks them «На сайте» (POST /admin/products/{id}/decant-prices).
 */
function DecantPrices({
  productId,
  variants,
  onSaved,
}: {
  productId: number;
  variants: AdminVariant[];
  onSaved: () => void;
}) {
  const decants = variants
    .filter((v) => v.is_decant && v.volume_ml)
    .sort((a, b) => (a.volume_ml ?? 0) - (b.volume_ml ?? 0));
  const bottle = bottleFor(variants);
  const storedMultiplier = useStoredMultiplier();
  const [typedMultiplier, setMultiplier] = useState<string | null>(null);
  const multiplier = typedMultiplier ?? storedMultiplier;
  const [perMl, setPerMl] = useState("");
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const suggestion = suggestedPerMl(bottle, parseNumber(multiplier));
  // Until the owner types «₸ за мл», it follows the suggestion.
  const shownPerMl = typed ? perMl : suggestion === null ? "" : String(suggestion);
  const per = parseNumber(shownPerMl);
  const prices = per > 0 ? decants.map((v) => [v.volume_ml as number, decantPrice(per, v.volume_ml as number)] as const) : [];

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const m = parseNumber(multiplier);
      if (m > 0) saveMultiplier(m);
      const r = await api<DecantPricesResult>(`/admin/products/${productId}/decant-prices`, {
        body: { prices: Object.fromEntries(prices), show: true },
      });
      setMsg({
        ok: true,
        text: r.show_decants
          ? "Цены распивов сохранены, распивы на сайте"
          : "Цены сохранены, но распивы выключены в «Настройках»: покупатели их не видят",
      });
      setTyped(false);
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 rounded-xl border border-line bg-cream/40 p-3" role="region" aria-label="Цены распивов">
      <div className="mb-2 font-semibold">Цены распивов</div>
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="space-y-1">
          <span className="block text-xs text-muted">{CURRENCY} за мл</span>
          <input
            className="input w-28"
            inputMode="decimal"
            aria-label="Цена за мл"
            value={shownPerMl}
            onChange={(e) => {
              setPerMl(e.target.value);
              setTyped(true);
            }}
          />
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted">Множитель</span>
          <input
            className="input w-20"
            inputMode="decimal"
            aria-label="Множитель цены распива"
            value={multiplier}
            onChange={(e) => {
              setMultiplier(e.target.value);
              setTyped(false);
            }}
          />
        </label>
        <div className="flex flex-wrap gap-3 pb-2">
          {prices.map(([ml, price]) => (
            <span key={ml}>
              {ml} мл: <b>{money(price)}</b>
            </span>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-gold btn-sm"
          disabled={busy || prices.length === 0}
          onClick={() => void save()}
        >
          Сохранить и показать
        </button>
      </div>
      <p className="mt-2 text-xs text-muted">
        {bottle
          ? `Подсказка: ${bottle.volume_ml} мл за ${money(bottle.retail_price)} = ${money(
              bottle.retail_price / (bottle.volume_ml ?? 1),
            )} за мл × множитель. Цены округляются вверх: до 10 ${CURRENCY}, от 5 000 ${CURRENCY} — до 100 ${CURRENCY}.`
          : "У товара нет флакона с ценой на сайте: впишите цену за мл сами."}
      </p>
      {msg && <div className="mt-2">{msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>}</div>}
    </div>
  );
}

/**
 * «+ Тестер» on a bottle's row: the tester of the same volume with the bottle's three prices less
 * a discount (10 % by default, remembered on this device). No cost: a tester has its own line in
 * the supplier's price list, and the next one sets it (a bottle's cost copied would make the real,
 * lower one look suspicious). Hidden from customers until the owner ticks «На сайте».
 */
function AddTester({
  productId,
  bottle,
  onCreated,
}: {
  productId: number;
  bottle: AdminVariant;
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [discount, setDiscount] = useState("10");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pct = parseNumber(discount);
  const ok = pct >= 0 && pct < 100;
  const retail = ok ? testerPrice(bottle.retail_price, pct) : null;
  const wholesale = ok ? testerPrice(bottle.wholesale_price, pct) : null;
  const bulk = ok ? testerPrice(bottle.bulk_price, pct) : null;

  if (!open)
    return (
      <button
        type="button"
        className="btn btn-outline btn-sm"
        onClick={() => {
          setDiscount(String(loadTesterDiscount()));
          setOpen(true);
        }}
      >
        + Тестер
      </button>
    );

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      saveTesterDiscount(pct);
      await api(`/admin/products/${productId}/variants`, {
        body: {
          volume_ml: bottle.volume_ml,
          option: bottle.option ?? "",
          is_tester: true,
          retail_price: retail,
          wholesale_price: wholesale,
          bulk_price: bulk,
          stock: 0,
          is_active: shown,
        },
      });
      setOpen(false);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex w-full flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-2 text-sm" role="group" aria-label="Новый тестер">
      <label className="space-y-1">
        <span className="block text-xs text-muted">Скидка от флакона, %</span>
        <input
          className="input w-20"
          inputMode="decimal"
          aria-label="Скидка тестера, %"
          value={discount}
          onChange={(e) => setDiscount(e.target.value)}
        />
      </label>
      <span className="pb-2 text-xs">
        Тестер {volumeLabel(bottle.volume_ml, false, bottle.option)}: {money(retail)} / {money(wholesale)} /{" "}
        {money(bulk)}
      </span>
      <label className="flex items-center gap-2 pb-2">
        <input type="checkbox" className="accent-gold" checked={shown} onChange={(e) => setShown(e.target.checked)} />
        Сразу на сайте
      </label>
      <span className="w-full text-xs text-muted">
        Себестоимость тестера придёт со следующим прайсом поставщика. Без отметки тестер скрыт от покупателей.
      </span>
      <button type="button" className="btn btn-gold btn-sm" disabled={busy || !ok || !retail} onClick={() => void create()}>
        Создать тестер
      </button>
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setOpen(false)}>
        Отмена
      </button>
      {error && <span className="w-full text-red-700">{error}</span>}
    </div>
  );
}

function VariantRow({
  kind,
  initial,
  seed,
  isNew = false,
  extra,
  tester,
  decantsShown,
  register,
  patch,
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
  /** «+ Тестер» under a bottle that has no tester of its volume. */
  tester?: React.ReactNode;
  /** Hands «Сохранить всё» this row's save while it has edits (null when it has none). */
  register?: (save: (() => Promise<void>) | null) => void;
  /** Saves the row without reloading the product (for «Сохранить всё»). */
  patch?: (row: Row, base: Row, stockNote: string, openedStock: string) => Promise<AdminVariant>;
  onSave: (row: Row, base: Row, stockNote: string, openedStock: string) => Promise<AdminVariant | void>;
  onDelete?: () => Promise<void>;
  onError: (msg: string | null) => void;
}) {
  const [row, setRow] = useState<Row>(initial);
  const fields = fieldsOf(kind);
  // The stock the field was last in step with the server at. While the owner hasn't touched the
  // field, it follows the server (an order or a receipt moved the stock after a reload).
  const [opened, setOpened] = useState(initial.stock);
  // What the server had when the row was last in step with it: an untouched row follows a reload
  // (prices set by «Цены распивов», a stock moved by an order); an edited one keeps its edits.
  // Field by field: what the owner didn't touch takes the server's new value; a field they edited
  // that the server also changed keeps their edit and the row warns (`stale`) before it is saved.
  const [synced, setSynced] = useState(initial);
  const [stale, setStale] = useState(false);
  if (JSON.stringify(initial) !== JSON.stringify(synced)) {
    const merged = { ...row } as Record<keyof Row, unknown>;
    let clash = false;
    for (const key of Object.keys(initial) as (keyof Row)[]) {
      if (key === "stock") continue;
      if (row[key] === synced[key]) merged[key] = initial[key];
      else if (initial[key] !== synced[key] && row[key] !== initial[key]) clash = true;
    }
    if (row.stock === opened) {
      merged.stock = initial.stock;
      setOpened(initial.stock);
    }
    setSynced(initial);
    setRow(merged as Row);
    if (clash) setStale(true);
  }
  const [stockNote, setStockNote] = useState("");
  const [busy, setBusy] = useState(false);
  // Why the server refused to delete this volume, shown under it.
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // After a save the row takes what the server stored («25 000» comes back as 25000), so it is not
  // left «edited» by formatting alone — that would keep «Сохранить всё» and the leave guard on.
  const adopt = (saved: AdminVariant | void) => {
    if (!saved) return;
    const r = toRow(saved);
    setRow(r);
    setOpened(r.stock);
    setSynced(r);
    setStale(false);
    setStockNote("");
  };
  const staleQuestion =
    "Цены этого объёма уже изменились на сервере (например, «Цены распивов» или прайс), а здесь остались ваши правки. Записать ваши значения поверх?";
  const stockChanged = !isNew && row.stock !== opened;
  const markup = markupText(row);
  const dirty = JSON.stringify(row) !== JSON.stringify(initial);
  // The latest row for «Сохранить всё» (it runs after this render).
  const latest = useRef({ row, stockNote, opened, synced, stale });
  useEffect(() => {
    latest.current = { row, stockNote, opened, synced, stale };
  });
  useEffect(() => {
    if (!register || !patch || isNew) return;
    register(
      dirty
        ? async () => {
            const { row: r, stockNote: note, opened: o, synced: base, stale: old } = latest.current;
            if (old && !confirm(staleQuestion)) throw new Error("не сохранено, цены на сервере новее");
            adopt(await patch(r, base, note, o));
          }
        : null,
    );
  }, [dirty, register, patch, isNew]);
  useEffect(() => () => register?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps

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
                await onSave(row, initial, "", opened);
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
                  if (stale && !confirm(staleQuestion)) return;
                  adopt(await onSave(row, synced, stockNote, opened));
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
      {!isNew && stale && dirty && (
        <p className="mt-2 text-xs text-amber-700 xl:col-span-full" role="status">
          Цены этого объёма изменились на сервере, пока здесь были ваши правки: проверьте их перед сохранением.
        </p>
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
        {tester && <div className="w-full xl:w-auto xl:self-end xl:pb-1">{tester}</div>}
      </div>
    </div>
  );
}
