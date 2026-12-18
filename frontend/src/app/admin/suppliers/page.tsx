"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { CONFIDENCE } from "@/components/admin/CardSuggestionPanel";
import { NewCardForm } from "@/components/admin/NewCardForm";
import { VariantPicker } from "@/components/admin/VariantPicker";
import { ErrorBox, Spinner, SuccessBox } from "@/components/ui";
import { api, downloadFile } from "@/lib/api";
import { dateTime, itemLabel, money, plural } from "@/lib/format";
import {
  findLines,
  handle,
  newReview,
  restore,
  reviewIsStale,
  type HandledLine,
  type Review,
} from "@/lib/price-review";
import { fileData, fileFrom, forgetReview, loadReview, saveReview } from "@/lib/price-review-store";
import type {
  CardSuggestion,
  IgnoredLine,
  LinksReport,
  NewCardResult,
  PriceChangeLine,
  PriceFormat,
  PriceListReport,
  Supplier,
  UnmatchedLine,
  VariantSearchItem,
} from "@/lib/types";
import { useApi } from "@/lib/use-api";

const FORMATS: Record<PriceFormat, string> = {
  usd_1c: "Прайс-лист 1С: цена в долларах и «ОПТ,ЦЕНА» в тенге",
  barcode_kzt: "Прайс со штрихкодами: «ОПТ» в тенге",
};

// How many unmatched lines and changes to show before «Показать все».
const SHOWN = 30;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const volumes = (n: number) => `${n} ${plural(n, "объёма", "объёмов", "объёмов")}`;

// Words of a price list line that say nothing about which perfume it is.
const NOISE = new Set(
  "edp edt edc eau de parfum parfume perfume extrait tester test new pour homme femme men women for spray ml m w l u".split(" "),
);

/** A search to start linking a line with: its first two words, without volume, type and notes. */
function guess(line: string): string {
  return line
    .replace(/\([^)]*\)/g, " ")
    .replace(/\d+([.,]\d+)?\s*(ml|мл|g)?\b/gi, " ")
    .replace(/[^\p{L}\p{N}&' -]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w.toLowerCase()))
    .slice(0, 2)
    .join(" ");
}

export default function SuppliersPage() {
  const { data, error, reload } = useApi<Supplier[]>("/admin/suppliers");
  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Spinner />;
  return (
    <div className="max-w-5xl space-y-6">
      <AdminHeader title="Поставщики" />
      <p className="text-sm text-muted">
        Себестоимость объёма — цена основного поставщика, а если у него этого товара нет — цена
        другого. Когда прайс меняет себестоимость, цены продажи считаются по наценкам объёма
        (себестоимость × наценка, вверх до 100{" "}₸) и никогда не снижаются: если выходит
        ниже, остаётся прежняя цена. Сначала сайт показывает, что изменится, а применяет только по
        кнопке.
      </p>
      {data.map((s) => (
        <SupplierCard key={s.id} supplier={s} onChanged={reload} />
      ))}
      <NewSupplier onAdded={reload} />
    </div>
  );
}

const FORMAT_KEYS = Object.keys(FORMATS) as PriceFormat[];

/** «+ Добавить поставщика»: a name and one of the price list formats the site reads. */
function NewSupplier({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [format, setFormat] = useState<PriceFormat>("barcode_kzt");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(true)}>
        + Добавить поставщика
      </button>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/admin/suppliers", { body: { name: name.trim(), price_format: format } });
      setOpen(false);
      setName("");
      onAdded();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="card space-y-3 p-5">
      <div className="font-semibold">Новый поставщик</div>
      <SupplierFields name={name} format={format} onName={setName} onFormat={setFormat} />
      <p className="text-xs text-muted">
        Основной поставщик не меняется: цена нового станет себестоимостью только у товаров, которых нет в прайсе
        основного.
      </p>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
          Добавить
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setOpen(false)}>
          Отмена
        </button>
      </div>
    </form>
  );
}

function SupplierFields({
  name,
  format,
  onName,
  onFormat,
  formatLocked = false,
}: {
  name: string;
  format: PriceFormat;
  onName: (v: string) => void;
  onFormat: (v: PriceFormat) => void;
  /** The main supplier's 1С list is read in its format: it is shown, not changed. */
  formatLocked?: boolean;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block">
        <span className="label">Имя поставщика</span>
        <input className="input" required maxLength={64} value={name} onChange={(e) => onName(e.target.value)} />
      </label>
      <label className="block">
        <span className="label">Формат прайса</span>
        <select
          className="input"
          value={format}
          disabled={formatLocked}
          onChange={(e) => onFormat(e.target.value as PriceFormat)}
        >
          {FORMAT_KEYS.map((f) => (
            <option key={f} value={f}>
              {FORMATS[f]}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

/** The supplier's latest uploaded list as the server has it now (null: none yet). */
async function latestListId(supplierId: number): Promise<number | null> {
  const all = await api<Supplier[]>("/admin/suppliers");
  return all.find((s) => s.id === supplierId)?.last_list?.id ?? null;
}

function staleText(fileName: string): string {
  return `Проверка прайса «${fileName}» сброшена: у поставщика с тех пор загружен другой прайс (или прошло больше суток). Выберите файл заново.`;
}

function SupplierCard({ supplier, onChanged }: { supplier: Supplier; onChanged: () => void }) {
  const priceInput = useRef<HTMLInputElement>(null);
  const linksInput = useRef<HTMLInputElement>(null);
  // The checked list: its name, the file while the page has it, and the review. The card mounts
  // in the browser only (after the suppliers load), so the tab's kept review is its first state.
  // A review kept from before the supplier got a newer list (or over a day old) is dropped:
  // applying that file would bring old costs back.
  const [{ stored, dropped }] = useState(() => {
    const s = loadReview(supplier.id);
    if (s && reviewIsStale(s.review, supplier.last_list)) {
      forgetReview(supplier.id);
      return { stored: null, dropped: s.fileName };
    }
    return { stored: s, dropped: null };
  });
  const [fileName, setFileName] = useState<string | null>(stored?.fileName ?? null);
  const [kept, setKept] = useState<string | null>(stored?.fileData ?? null);
  const [file, setFile] = useState<File | null>(() =>
    stored?.fileData ? fileFrom(stored.fileData, stored.fileName) : null,
  );
  const [review, setReview] = useState<Review | null>(stored?.review ?? null);
  const [linksReport, setLinksReport] = useState<LinksReport | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(dropped ? staleText(dropped) : null);
  const [editing, setEditing] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const last = supplier.last_list;

  // The card just made from a line, until the owner leaves the page or makes another.
  const [made, setMade] = useState<NewCardResult | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);

  // The review is kept in this tab as it changes (sessionStorage: closing the tab forgets it).
  useEffect(() => {
    if (review && fileName) saveReview(supplier.id, { fileName, review, fileData: kept });
    else forgetReview(supplier.id);
  }, [review, fileName, kept, supplier.id]);

  const send = (f: File, dryRun: boolean) => {
    const form = new FormData();
    form.append("file", f);
    return api<PriceListReport>(`/admin/suppliers/${supplier.id}/price-list`, {
      form,
      query: { dry_run: dryRun },
    });
  };

  const check = async (f: File): Promise<PriceListReport | null> => {
    setBusy(true);
    setError(null);
    try {
      // The latest list as the server has it now (this page's copy may lag behind an apply).
      const [report, now] = await Promise.all([send(f, true), latestListId(supplier.id)]);
      setReview(newReview(report, now));
      return report;
    } catch (err) {
      setError(errorText(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const pick = async (f: File) => {
    const data = await fileData(f);
    setFile(f);
    setFileName(f.name);
    setKept(data);
    setNotice(null);
    setMade(null);
    setReview(null);
    await check(f);
  };

  const close = () => {
    setReview(null);
    setFile(null);
    setFileName(null);
    setKept(null);
  };

  // The supplier got a newer list elsewhere while this one waited (the parent reloaded): the
  // review is dropped. Adjusted while rendering, when the latest list changes.
  const lastId = last?.id ?? null;
  const [seenLastId, setSeenLastId] = useState(lastId);
  if (seenLastId !== lastId) {
    setSeenLastId(lastId);
    if (review && reviewIsStale(review, last)) {
      setNotice(staleText(fileName ?? ""));
      close();
    }
  }

  const apply = async () => {
    if (!file || !review) return;
    // The lines handled here are priced only by a new check: the confirm shows what it found.
    // The list this file was checked against is looked up first: the page may have stood open
    // while a newer list was applied elsewhere.
    setBusy(true);
    setError(null);
    let fresh: PriceListReport;
    try {
      const now = await latestListId(supplier.id);
      if (reviewIsStale(review, now === null ? null : { id: now })) {
        setNotice(staleText(file.name));
        close();
        onChanged();
        return;
      }
      fresh = await send(file, true);
      // Cancelling the question keeps the lines handled here (and their «Вернуть»).
      setReview((r) => r && { ...newReview(fresh, now), handled: r.handled });
    } catch (err) {
      setError(errorText(err));
      return;
    } finally {
      setBusy(false);
    }
    if (!confirm(`Загрузить прайс «${file.name}»? Цены изменятся у ${volumes(fresh.prices_raised)}.`)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await send(file, false);
      close();
      setMade(null);
      setNotice(
        `Прайс «${file.name}» загружен: сопоставлено ${r.matched} из ${r.lines} строк, ` +
          `цены выросли у ${volumes(r.prices_raised)}.`,
      );
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // A line handled here changes the report on the page; the list is not checked again.
  const link = async (line: string, variantId: number | null, label: string | null = null) => {
    await api(`/admin/suppliers/${supplier.id}/links`, { body: { line, variant_id: variantId } });
    const kind = variantId === null ? "ignored" : "linked";
    setReview((r) => r && handle(r, line, kind, { label, variant_id: variantId }));
    onChanged();
  };

  const created = async (card: NewCardResult, line: string) => {
    setMade(card);
    setUndoError(null);
    setReview((r) => r && handle(r, line, "created", { label: card.label, variant_id: card.variant_id, made: card }));
    onChanged();
  };

  /** «Вернуть»: the link (or the card made from the line) is taken back; the line is unmatched again. */
  const giveBack = async (h: HandledLine) => {
    setUndoError(null);
    try {
      if (h.kind === "created" && h.made) {
        await api(`/admin/cards/${h.made.variant_id}`, {
          method: "DELETE",
          query: { product_created: h.made.product_created, brand_created: h.made.brand_created },
        });
        if (made?.variant_id === h.made.variant_id) setMade(null);
      } else {
        await api(`/admin/suppliers/${supplier.id}/links`, { method: "DELETE", query: { line: h.line } });
      }
      setReview((r) => r && restore(r, h.line));
      onChanged();
    } catch (err) {
      setUndoError(errorText(err));
    }
  };

  const undo = async () => {
    if (!made) return;
    const h = review?.handled.find((x) => x.made?.variant_id === made.variant_id);
    if (h) return giveBack(h);
    setUndoError(null);
    try {
      await api(`/admin/cards/${made.variant_id}`, {
        method: "DELETE",
        query: { product_created: made.product_created, brand_created: made.brand_created },
      });
      setMade(null);
      onChanged();
    } catch (err) {
      setUndoError(errorText(err));
    }
  };

  const importLinks = async (f: File) => {
    setBusy(true);
    setLinksError(null);
    setLinksReport(null);
    const form = new FormData();
    form.append("file", f);
    try {
      setLinksReport(await api<LinksReport>(`/admin/suppliers/${supplier.id}/links/import`, { form }));
      onChanged();
    } catch (err) {
      // Shown by the links buttons, not under «Загрузить прайс», where it read as a price list error.
      setLinksError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Удалить поставщика «${supplier.name}»?`)) return;
    setError(null);
    try {
      await api(`/admin/suppliers/${supplier.id}`, { method: "DELETE" });
      close();
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl font-semibold">
            {supplier.name}
            {supplier.is_main && (
              <span className="ml-2 align-middle text-xs font-normal text-gold">основной</span>
            )}
          </h2>
          <p className="text-sm text-muted">{FORMATS[supplier.price_format]}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setEditing(!editing)}>
            Изменить
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => priceInput.current?.click()}
          >
            Загрузить прайс
          </button>
        </div>
        <input
          ref={priceInput}
          type="file"
          accept=".xlsx,.xlsm,.csv"
          className="hidden"
          aria-label={`Прайс ${supplier.name}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void pick(f);
          }}
        />
      </div>

      {editing && (
        <EditSupplier
          supplier={supplier}
          onDone={() => {
            setEditing(false);
            onChanged();
          }}
          onCancel={() => setEditing(false)}
          onDelete={supplier.is_main ? null : remove}
        />
      )}

      <div className="grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <div className="text-xs text-muted">Цены у товаров</div>
          {volumes(supplier.prices)}
        </div>
        <div>
          <div className="text-xs text-muted">Строк прайса привязано</div>
          {supplier.links}
          {supplier.ignored > 0 && (
            <>
              {" · "}
              <button type="button" className="text-muted underline" onClick={() => setShowIgnored(!showIgnored)}>
                не наш товар: {supplier.ignored}
              </button>
            </>
          )}
        </div>
        <div>
          <div className="text-xs text-muted">Последний прайс</div>
          {last ? (
            <>
              {last.file_name} · {dateTime(last.uploaded_at)}
              <div className="text-xs text-muted">
                сопоставлено {last.matched} из {last.lines}
              </div>
            </>
          ) : (
            "ещё не загружали"
          )}
        </div>
      </div>

      {showIgnored && (
        <IgnoredLines
          supplierId={supplier.id}
          onReturned={(line) => {
            onChanged();
            // A line given back here is unmatched in the review on the page too.
            setReview((r) => r && restore(r, line));
          }}
          onClose={() => setShowIgnored(false)}
        />
      )}

      {notice && <SuccessBox>{notice}</SuccessBox>}
      {error && <ErrorBox>{error}</ErrorBox>}
      {made && (
        <SuccessBox>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              {made.product_created ? "Создан товар" : "Добавлен объём к товару"}{" "}
              <Link href={`/admin/products/${made.product_id}`} className="font-medium underline">
                {made.label}
              </Link>
              : строка привязана.
            </span>
            <button type="button" className="underline" onClick={undo}>
              Отменить
            </button>
            <button type="button" className="text-muted underline" onClick={() => setMade(null)}>
              Скрыть
            </button>
          </div>
          {made.photo_note && <div className="mt-1 text-amber-800">{made.photo_note}: добавьте фото в карточке.</div>}
        </SuccessBox>
      )}
      {undoError && <ErrorBox>{undoError}</ErrorBox>}
      {busy && !review && <Spinner label="Читаю прайс…" />}
      {review && fileName && (
        <ReportView
          review={review}
          fileName={fileName}
          hasFile={!!file}
          busy={busy}
          onApply={apply}
          onRefresh={() => (file ? void check(file) : priceInput.current?.click())}
          onCancel={close}
          onLink={link}
          onGiveBack={giveBack}
          supplierId={supplier.id}
          onCreated={created}
        />
      )}

      <div className="space-y-2 border-t border-line pt-4">
        <div className="text-sm font-semibold">Сопоставление строк прайса с товарами</div>
        <p className="text-xs text-muted">
          Сайт запоминает, какой товар какой строке прайса соответствует: строки находятся по
          тексту, у прайса со штрихкодами — ещё и по штрихкоду. Сопоставление можно скачать,
          поправить в Excel и загрузить обратно.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() =>
              downloadFile(`/admin/suppliers/${supplier.id}/links/export`, `сопоставление_${supplier.name}.xlsx`)
            }
          >
            Скачать сопоставление
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={busy}
            onClick={() => linksInput.current?.click()}
          >
            Загрузить сопоставление
          </button>
          <input
            ref={linksInput}
            type="file"
            accept=".xlsx,.xlsm,.csv"
            className="hidden"
            aria-label={`Сопоставление ${supplier.name}`}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importLinks(f);
            }}
          />
        </div>
        {linksError && <ErrorBox>{linksError}</ErrorBox>}
        {linksReport && (
          <div className="rounded-lg bg-cream/60 p-3 text-sm">
            Строк: {linksReport.rows}, привязано: {linksReport.linked}, не наш товар:{" "}
            {linksReport.ignored}.
            {review && " Отчёт выше это ещё не учитывает: нажмите «Обновить отчёт»."}
            {linksReport.problems.length > 0 && (
              <>
                {" "}
                Не получилось: {linksReport.problems.length}.
                <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs">
                  {linksReport.problems.map((p) => (
                    <li key={p.row}>
                      Строка {p.row}: {p.line} — {p.error}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** «Изменить»: the name and the price list format; the main supplier can't be deleted. */
function EditSupplier({
  supplier,
  onDone,
  onCancel,
  onDelete,
}: {
  supplier: Supplier;
  onDone: () => void;
  onCancel: () => void;
  onDelete: (() => void) | null;
}) {
  const [name, setName] = useState(supplier.name);
  const [format, setFormat] = useState<PriceFormat>(supplier.price_format);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = supplier.is_main ? { name: name.trim() } : { name: name.trim(), price_format: format };
      await api(`/admin/suppliers/${supplier.id}`, { method: "PATCH", body });
      onDone();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="space-y-3 rounded-lg border border-line bg-cream/40 p-3">
      <SupplierFields
        name={name}
        format={format}
        onName={setName}
        onFormat={setFormat}
        formatLocked={supplier.is_main}
      />
      <p className="text-xs text-muted">
        Черновики приёмок с этим поставщиком получат новое имя. Если по нему уже проведены приёмки, имя не
        меняется: они хранят его.
        {onDelete
          ? " Удалить можно только поставщика без цен, прайсов, сопоставлений и приёмок."
          : " Основного поставщика удалить нельзя, его формат прайса не меняется."}
      </p>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
          Сохранить
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
        {onDelete && (
          <button type="button" className="btn btn-danger btn-sm ml-auto" disabled={busy} onClick={onDelete}>
            Удалить поставщика
          </button>
        )}
      </div>
    </form>
  );
}

const IGNORED_PAGE = 50;

/** The lines marked «не наш товар», with a search and «Вернуть». */
function IgnoredLines({
  supplierId,
  onReturned,
  onClose,
}: {
  supplierId: number;
  onReturned: (line: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<IgnoredLine[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (query: string, offset: number) => {
    try {
      const page = await api<IgnoredLine[]>(`/admin/suppliers/${supplierId}/ignored`, {
        query: { q: query.trim() || undefined, limit: IGNORED_PAGE + 1, offset },
      });
      setMore(page.length > IGNORED_PAGE);
      setItems((before) => [...(offset ? (before ?? []) : []), ...page.slice(0, IGNORED_PAGE)]);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => void load(q, 0), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const giveBack = async (line: string) => {
    try {
      await api(`/admin/suppliers/${supplierId}/links`, { method: "DELETE", query: { line } });
      setItems((all) => (all ?? []).filter((x) => x.line !== line));
      onReturned(line);
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-line bg-cream/40 p-3" data-testid="ignored-lines">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Не наш товар</span>
        <span className="text-xs text-muted">«Вернуть» — строка снова будет несопоставленной в следующей проверке</span>
        <button type="button" className="ml-auto text-sm text-muted underline" onClick={onClose}>
          Скрыть
        </button>
      </div>
      <input className="input" placeholder="Найти строку" value={q} onChange={(e) => setQ(e.target.value)} />
      {error && <ErrorBox>{error}</ErrorBox>}
      {!items && !error && <Spinner />}
      {items && items.length === 0 && <p className="text-sm text-muted">Ничего не найдено</p>}
      {items && items.length > 0 && (
        <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-white">
          {items.map((x) => (
            <li key={x.line} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 break-words">{x.line}</span>
              <span className="text-xs text-muted">{dateTime(x.created_at)}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void giveBack(x.line)}>
                Вернуть
              </button>
            </li>
          ))}
        </ul>
      )}
      {more && items && (
        <button type="button" className="text-sm text-muted underline" onClick={() => void load(q, items.length)}>
          Показать ещё
        </button>
      )}
    </div>
  );
}

const KIND_TEXT: Record<HandledLine["kind"], string> = {
  linked: "привязана к",
  ignored: "не наш товар",
  created: "создан товар",
};

function ReportView({
  review,
  fileName,
  hasFile,
  busy,
  onApply,
  onRefresh,
  onCancel,
  onLink,
  onGiveBack,
  supplierId,
  onCreated,
}: {
  review: Review;
  fileName: string;
  hasFile: boolean;
  busy: boolean;
  onApply: () => void;
  onRefresh: () => void;
  onCancel: () => void;
  onLink: (line: string, variantId: number | null, label?: string | null) => Promise<void>;
  onGiveBack: (h: HandledLine) => Promise<void>;
  supplierId: number;
  onCreated: (made: NewCardResult, line: string) => Promise<void>;
}) {
  const report = review.report;
  const [allLines, setAllLines] = useState(false);
  const [allChanges, setAllChanges] = useState(false);
  const [search, setSearch] = useState("");
  const found = findLines(report.unmatched, search);
  const unmatched = allLines ? found : found.slice(0, SHOWN);
  // «Подобрать фото для всех»: every unmatched line, not only the ones shown (the list opens whole
  // so the answers show up as they come), one after another (the server reads the other site
  // politely), each answer shown under its line; «Остановить» stops after the line being read.
  // A line that failed is tried again by «Подобрать для остальных»; three failures in a row stop
  // the run (no connection, or the other site is down).
  const [suggestions, setSuggestions] = useState<Record<string, CardSuggestion>>({});
  const [suggesting, setSuggesting] = useState(false);
  const [halted, setHalted] = useState<string | null>(null);
  const stop = useRef(false);
  const suggestAll = async () => {
    setSuggesting(true);
    setHalted(null);
    setAllLines(true);
    stop.current = false;
    let failedInRow = 0;
    for (const u of report.unmatched) {
      if (stop.current) break;
      const had = suggestions[u.line];
      if (had && !had.error) continue;
      try {
        const s = await api<CardSuggestion>("/admin/cards/suggest", {
          body: { line: u.line, barcode: u.barcode },
        });
        setSuggestions((all) => ({ ...all, [u.line]: s }));
        failedInRow = 0;
        if (!s.enabled) break;
      } catch (err) {
        setSuggestions((all) => ({
          ...all,
          [u.line]: { enabled: true, candidates: [], card: null, error: errorText(err) },
        }));
        failedInRow += 1;
        if (failedInRow >= 3) {
          setHalted(
            `Остановлено: три строки подряд не удалось подобрать (${errorText(err)}). Проверьте связь ` +
              "и нажмите «Подобрать для остальных».",
          );
          break;
        }
      }
    }
    setSuggesting(false);
  };
  const toSuggest = report.unmatched.length;
  // Only answers count as done: a failed line is tried again.
  const suggested = report.unmatched.filter((u) => suggestions[u.line] && !suggestions[u.line].error).length;
  const failed = report.unmatched.filter((u) => suggestions[u.line]?.error).length;
  const changes = allChanges ? report.changes : report.changes.slice(0, SHOWN);
  const facts: string[] = [];
  if (report.supplier_new) facts.push(`новая цена поставщика у ${volumes(report.supplier_new)}`);
  if (report.supplier_up) facts.push(`цена поставщика выросла у ${volumes(report.supplier_up)}`);
  if (report.supplier_down) facts.push(`снизилась у ${volumes(report.supplier_down)}`);
  const edited = review.handled.length > 0;

  return (
    <div className="space-y-4 rounded-xl border border-gold/60 bg-cream/40 p-4" data-testid="price-list-report">
      <div className="space-y-1 text-sm">
        <div className="font-semibold">Проверка «{fileName}» — ещё ничего не изменено</div>
        <div>
          Строк с ценой: {report.lines}. Сопоставлено: {report.matched}
          {report.by_barcode > 0 && ` (по штрихкоду ${report.by_barcode})`}, не наш товар:{" "}
          {report.ignored}, не сопоставлено: {report.unmatched.length}.
          {report.duplicates > 0 &&
            ` Строк с тем же товаром, что и в другой строке: ${report.duplicates} (берётся большая цена).`}
        </div>
        {facts.length > 0 && <div>{upperFirst(facts.join(", "))}.</div>}
        <div>
          Себестоимость выросла у {volumes(report.cost_up)}, снизилась у{" "}
          {volumes(report.cost_down)}
          {report.prices_kept > 0 && ` (у ${volumes(report.prices_kept)} цены продажи остаются прежними)`}.
        </div>
        <div>
          <b>Цены продажи вырастут у {volumes(report.prices_raised)}.</b>
          {report.remembered > 0 &&
            ` У ${volumes(report.remembered)} это первая себестоимость: сайт запомнит наценки их цен, цены не изменятся.`}
        </div>
        {edited && (
          <div className="text-amber-800">
            Разобрано строк: {review.handled.length}. Их себестоимость и цены посчитаются при «Обновить отчёт» и
            перед «Применить».
          </div>
        )}
        {!hasFile && (
          <div className="text-amber-800">
            Файл не сохранился на странице: для «Обновить отчёт» и «Применить» выберите его ещё раз.
          </div>
        )}
      </div>
      {report.waiting_for_main && (
        <ErrorBox>
          Прайс основного поставщика ещё не загружали. Пока его нет, этот прайс только запоминает
          цены поставщика: себестоимость и цены продажи не изменятся. Сначала загрузите прайс
          основного поставщика.
        </ErrorBox>
      )}
      <PriceListWarnings report={report} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-gold" disabled={busy || !hasFile} onClick={onApply}>
          Применить
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={onRefresh}>
          {hasFile ? "Обновить отчёт" : "Выбрать файл снова"}
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
      </div>

      {(report.unmatched.length > 0 || search) && (
        <div className="space-y-2">
          <div className="text-sm font-semibold">
            Не сопоставлено: {report.unmatched.length}
            <span className="font-normal text-muted">
              {" "}
              — привяжите строку к товару или отметьте «не наш товар», сайт это запомнит
            </span>
          </div>
          <input
            className="input"
            placeholder="Найти строку: бренд, название, штрихкод"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {suggesting ? (
              <>
                <Spinner
                  label={`Подбираю фото и описание: ${suggested} из ${toSuggest}${failed ? `, не удалось ${failed}` : ""}…`}
                />
                <button type="button" className="btn btn-outline btn-sm" onClick={() => (stop.current = true)}>
                  Остановить
                </button>
              </>
            ) : suggested < toSuggest ? (
              <>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void suggestAll()}>
                  {suggested || failed
                    ? `Подобрать для остальных (${toSuggest - suggested})`
                    : `Подобрать фото и описание для всех (${toSuggest})`}
                </button>
                {failed > 0 && !halted && <span className="text-red-600">Не удалось подобрать: {failed}.</span>}
              </>
            ) : (
              <span>Подобрано для всех {toSuggest}.</span>
            )}
            {halted && <span className="w-full text-red-600">{halted}</span>}
            <span className="text-xs text-muted">
              Ищет каждый аромат на Parfumo (около секунды на строку). Карточка создаётся, только когда вы
              нажмёте «Создать товар».
            </span>
          </div>
          {search && found.length === 0 && <p className="text-sm text-muted">Таких строк нет</p>}
          <ul className="divide-y divide-line rounded-lg border border-line bg-white">
            {unmatched.map((u) => (
              <UnmatchedRow
                key={`${u.row}:${u.line}`}
                suggestion={suggestions[u.line] ?? null}
                item={u}
                onLink={onLink}
                supplierId={supplierId}
                onCreated={onCreated}
              />
            ))}
          </ul>
          {!allLines && found.length > SHOWN && (
            <button type="button" className="text-sm text-muted underline" onClick={() => setAllLines(true)}>
              Показать все {found.length}
            </button>
          )}
        </div>
      )}

      {edited && (
        <div className="space-y-2">
          <div className="text-sm font-semibold">Разобрано в этой проверке: {review.handled.length}</div>
          <ul className="divide-y divide-line rounded-lg border border-line bg-white" data-testid="handled-lines">
            {review.handled.map((h) => (
              <li key={h.line} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words">
                  {h.line}
                  <span className="text-muted">
                    {" "}
                    — {KIND_TEXT[h.kind]}
                    {h.label && h.kind !== "ignored" ? ` «${h.label}»` : ""}
                  </span>
                </span>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void onGiveBack(h)}>
                  {h.kind === "created" ? "Отменить" : "Вернуть"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {report.changes.length > 0 && (
        <div className="space-y-2">
          <div className="text-sm font-semibold">Что изменится</div>
          <div className="overflow-x-auto">
            <table className="table-base bg-white">
              <thead>
                <tr>
                  <th>Товар</th>
                  <th>Поставщик</th>
                  <th>Себестоимость</th>
                  <th>Розница</th>
                  <th>Опт</th>
                  <th>Кр. опт</th>
                </tr>
              </thead>
              <tbody>
                {changes.map((c) => (
                  <ChangeRow key={c.variant_id} change={c} />
                ))}
              </tbody>
            </table>
          </div>
          {!allChanges && report.changes.length > SHOWN && (
            <button type="button" className="text-sm text-muted underline" onClick={() => setAllChanges(true)}>
              Показать все {report.changes.length}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const pickedLabel = (v: VariantSearchItem) =>
  `${v.brand_name} ${itemLabel(v.product_name, v.volume_ml, v.is_tester, v.option, v.is_decant)}`;

function UnmatchedRow({
  item,
  onLink,
  supplierId,
  onCreated,
  suggestion,
}: {
  suggestion: CardSuggestion | null;
  item: UnmatchedLine;
  onLink: (line: string, variantId: number | null, label?: string | null) => Promise<void>;
  supplierId: number;
  onCreated: (made: NewCardResult, line: string) => Promise<void>;
}) {
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (variantId: number | null, label: string | null = null) => {
    setBusy(true);
    setError(null);
    try {
      await onLink(item.line, variantId, label);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium break-words">{item.line}</div>
          <div className="text-xs text-muted">
            {money(item.price)}
            {item.barcode && ` · ${item.barcode}`} · строка {item.row}
          </div>
          <SuggestionLine suggestion={suggestion} />
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={busy}
          onClick={() => {
            setPicking(!picking);
            setCreating(false);
          }}
        >
          Привязать
        </button>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={busy}
          onClick={() => {
            setCreating(!creating);
            setPicking(false);
          }}
        >
          Создать товар
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => run(null)}>
          Не наш товар
        </button>
      </div>
      {picking && (
        <VariantPicker
          autoFocus
          initialQuery={guess(item.line)}
          placeholder="Найдите товар на сайте"
          onPick={(v) => run(v.variant_id, pickedLabel(v))}
        />
      )}
      {creating && (
        <NewCardForm
          line={item.line}
          barcode={item.barcode}
          supplierId={supplierId}
          onCreated={(made) => onCreated(made, item.line)}
          onCancel={() => setCreating(false)}
          onLink={(variantId, label) => run(variantId, label ?? null)}
          suggestion={suggestion}
        />
      )}
      {error && <ErrorBox>{error}</ErrorBox>}
    </li>
  );
}

/** What «Подобрать для всех» found for a line, in one row: the photo, the name, how sure. */
function SuggestionLine({ suggestion }: { suggestion: CardSuggestion | null }) {
  if (!suggestion || !suggestion.enabled) return null;
  const card = suggestion.card;
  const top = suggestion.candidates[0];
  if (!card || !top) {
    return (
      <div className="mt-1 text-xs text-muted">
        {suggestion.error ?? "В базе ароматов не нашёлся: можно вставить ссылку в «Создать товар»"}
      </div>
    );
  }
  const sure = card.barcode_match ? { label: "Совпал штрихкод", className: CONFIDENCE.high.className } : CONFIDENCE[top.confidence];
  return (
    <div className="mt-1 flex items-center gap-2 text-xs">
      {card.image_url && (
         
        <img src={card.image_url} alt="" className="h-10 w-10 rounded border border-line bg-white object-contain" />
      )}
      <span>
        {card.brand} {card.name}
        {card.year ? `, ${card.year}` : ""}
      </span>
      <span className={`rounded px-1.5 py-0.5 ${sure.className}`}>{sure.label}</span>
    </div>
  );
}

function ChangeRow({ change: c }: { change: PriceChangeLine }) {
  return (
    <tr>
      <td>
        <Link href={`/admin/products/${c.product_id}`} className="hover:text-gold">
          {c.label}
        </Link>
        <div className="text-xs text-muted">{c.line}</div>
      </td>
      <Cell from={c.supplier_old} to={c.supplier_new} />
      <Cell from={c.cost_old} to={c.cost_new} />
      <Cell from={c.retail_old} to={c.retail_new} />
      <Cell from={c.wholesale_old} to={c.wholesale_new} />
      <Cell from={c.bulk_old} to={c.bulk_new} />
    </tr>
  );
}

function Cell({ from, to }: { from: number | null; to: number | null }) {
  if (from === to) return <td className="whitespace-nowrap text-muted">{money(to)}</td>;
  return (
    <td className="whitespace-nowrap">
      <span className="text-muted">{money(from)} → </span>
      <b className={from !== null && to !== null && to < from ? "text-emerald-700" : ""}>{money(to)}</b>
    </td>
  );
}

/** What the list could not do on its own: odd costs held back, prices not read or not raised. */
function PriceListWarnings({ report }: { report: PriceListReport }) {
  const { suspicious, unreadable, prices_not_raised } = report;
  if (!suspicious.length && !unreadable.length && !prices_not_raised) return null;
  return (
    <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
      {suspicious.length > 0 && (
        <div>
          <div className="font-semibold">
            Не применится — проверьте: {suspicious.length}
            <span className="font-normal text-muted">
              {" "}
              — цена поставщика запомнится, а себестоимость и цены продажи останутся прежними
            </span>
          </div>
          <ul className="mt-1 space-y-1">
            {suspicious.map((x) => (
              <li key={x.variant_id}>
                <Link href={`/admin/products/${x.product_id}`} className="font-medium hover:text-gold">
                  {x.label}
                </Link>
                <span className="text-muted"> · «{x.line}»</span>: {x.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {unreadable.length > 0 && (
        <div>
          <div className="font-semibold">
            Цена не прочитана: {unreadable.length} {plural(unreadable.length, "строка", "строки", "строк")}
          </div>
          <ul className="mt-1 space-y-1">
            {unreadable.map((u) => (
              <li key={u.row}>
                Строка {u.row}: «{u.line}» — <span className="text-muted">«{u.value}»</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {prices_not_raised > 0 && (
        <div>
          У {volumes(prices_not_raised)} себестоимость вырастет, а цены продажи — нет: по наценкам оптовая цена стала бы
          выше розничной. Поправьте их цены вручную.
        </div>
      )}
    </div>
  );
}
