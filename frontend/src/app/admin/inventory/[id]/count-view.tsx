"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ScanField, type ScanResult } from "@/components/admin/ScanField";
import { UnknownBarcode, showUnknown } from "@/components/admin/UnknownBarcode";
import { VariantPicker } from "@/components/admin/VariantPicker";
import { TrashIcon } from "@/components/icons";
import { ErrorBox, Spinner, SuccessBox } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { bigDifferences, dateTime, itemLabel } from "@/lib/format";
import type { CountLine, MissingLine, MissingScope, MissingScopes, StockCount } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export function CountView({ id }: { id: number }) {
  const { data, error } = useApi<StockCount>(`/admin/counts/${id}`);
  const [doc, setDoc] = useState<StockCount | null>(null);
  // The latest document right away (state lags a render behind fast consecutive scans).
  const latest = useRef<StockCount | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmPost, setConfirmPost] = useState(false);
  const [checkedBig, setCheckedBig] = useState(false);
  const [busy, setBusy] = useState(false);
  const [onlyDiff, setOnlyDiff] = useState(false);
  // The line just scanned stays in «Только расхождения» a moment even when it now matches, so
  // the scan is seen; the next scan or a few seconds let it go.
  const [pinned, setPinned] = useState<number | null>(null);
  const pinTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (pinTimer.current) clearTimeout(pinTimer.current);
  }, []);
  const router = useRouter();
  const count = doc ?? data;

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!count) return <Spinner />;

  const draft = count.status === "draft";
  const base = `/admin/counts/${id}`;

  const apply = (c: StockCount) => {
    latest.current = c;
    setDoc(c);
  };

  const run = async (fn: () => Promise<StockCount | void>, okText?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const c = await fn();
      if (c) apply(c);
      if (okText) setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const scan = async (code: string): Promise<ScanResult> => {
    const before = latest.current ?? count;
    let c: StockCount;
    try {
      c = await api<StockCount>(`${base}/scan`, { body: { code } });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setUnknown(code);
        return {
          ok: false,
          title: `Штрихкод ${code} не найден`,
          detail: "Его нет в каталоге. Привяжите код к товару — в следующий раз он найдётся сам.",
          action: { label: "Привязать к товару", run: () => showUnknown() },
        };
      }
      throw e;
    }
    apply(c);
    setUnknown(null);
    if (pinTimer.current) clearTimeout(pinTimer.current);
    setPinned(c.touched_line_id);
    pinTimer.current = setTimeout(() => setPinned(null), PIN_MS);
    const line = c.items.find((i) => i.id === c.touched_line_id);
    if (!line) return { ok: true, title: "Посчитано" };
    const lineUrl = `${base}/lines/${line.id}`;
    // Undo removes a line this scan created; otherwise it puts the old count back.
    const existed = before.items.some((i) => i.id === line.id);
    const counted = line.counted - 1;
    return {
      ok: true,
      title: line.label,
      detail: line.expected !== null ? `В системе ${line.expected} шт.` : undefined,
      quantity: {
        label: "Посчитано, шт.",
        value: line.counted,
        min: 0,
        set: async (n) => {
          const updated = await api<StockCount>(lineUrl, { method: "PATCH", body: { counted: n } });
          apply(updated);
          return updated.items.find((i) => i.id === line.id)?.counted ?? n;
        },
      },
      undo: async () => {
        apply(
          await api<StockCount>(
            lineUrl,
            existed ? { method: "PATCH", body: { counted } } : { method: "DELETE" },
          ),
        );
      },
    };
  };

  const big = bigDifferences(count.items);
  const mismatches = count.items.filter((i) => i.expected !== null && i.counted !== i.expected);
  const shown = onlyDiff
    ? count.items.filter((i) => i.id === pinned || (i.expected !== null && i.counted !== i.expected))
    : count.items;

  return (
    <div className="space-y-5">
      <Link href="/admin/inventory" className="text-sm text-muted hover:text-ink">
        ← Все пересчёты
      </Link>
      <AdminHeader
        title={
          <>
            Пересчёт № {count.id}{" "}
            <span className={`chip align-middle font-sans ${draft ? "border-gold text-gold" : ""}`}>
              {draft ? "Идёт пересчёт" : "Проведена"}
            </span>
          </>
        }
      />
      <NoteField key={`${count.id}-${draft}`} count={count} onSaved={(c) => apply(c)} />

      {draft && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card p-4">
            <div className="label">Сканер</div>
            <ScanField onScan={scan} cameraTitle={`Пересчёт № ${count.id}`} />
            <p className="mt-2 text-xs text-muted">
              Один скан — одна штука. Несколько одинаковых — впишите количество в строке.
            </p>
          </div>
          <div className="card p-4">
            <div className="label">Товар без штрихкода или которого нет на полке</div>
            <VariantPicker
              onPick={(item) =>
                run(
                  () =>
                    api<StockCount>(`${base}/lines`, {
                      body: { variant_id: item.variant_id, quantity: 0 },
                    }),
                  `Добавлено: ${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)} — укажите количество`,
                )
              }
            />
          </div>
        </div>
      )}

      {unknown && draft && (
        <UnknownBarcode
          id="unknown-barcode"
          code={unknown}
          onCancel={() => setUnknown(null)}
          onAttached={(item) =>
            run(async () => {
              const c = await api<StockCount>(`${base}/scan`, { body: { code: unknown } });
              setUnknown(null);
              return c;
            }, `Штрихкод привязан к «${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}», посчитано +1`)
          }
        />
      )}

      {draft && (
        <MissingPanel
          countId={count.id}
          lines={count.items.length}
          onAdded={(c, n) => {
            apply(c);
            const skipped = c.zero_skipped ?? 0;
            setMsg({
              ok: true,
              text:
                `Добавлено с нулём: ${c.zero_added ?? n} поз. Найдёте на полке — отсканируйте.` +
                (skipped > 0 ? ` Пропущено ${skipped} поз.: они ушли в минус (должны покупателям).` : ""),
            });
          }}
        />
      )}

      {msg && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}

      <div className="card p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-2xl font-semibold">Посчитано</h2>
          <span className="text-sm text-muted">
            {count.items.length} поз. · расхождений {mismatches.length} · итого{" "}
            <b className={count.difference < 0 ? "text-red-600" : count.difference > 0 ? "text-emerald-700" : "text-ink"}>
              {count.difference > 0 ? `+${count.difference}` : count.difference} шт.
            </b>
          </span>
          {count.items.length > 0 && (
            <label className="flex w-full items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-gold"
                checked={onlyDiff}
                onChange={(e) => setOnlyDiff(e.target.checked)}
              />
              Только расхождения
            </label>
          )}
        </div>
        {count.items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">Начните сканировать товар на полке.</p>
        ) : shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">Расхождений нет: всё сошлось.</p>
        ) : (
          <ul className="divide-y divide-line">
            {shown.map((line) => (
              <CountRow
                key={`${line.id}-${line.counted}`}
                line={line}
                draft={draft}
                highlight={line.id === count.touched_line_id}
                disabled={busy}
                onChange={(counted) =>
                  run(() =>
                    api<StockCount>(`${base}/lines/${line.id}`, {
                      method: "PATCH",
                      body: { counted },
                    }),
                  )
                }
                onDelete={() => {
                  if (!confirm(`Убрать из пересчёта «${line.label}»?`)) return;
                  void run(() => api<StockCount>(`${base}/lines/${line.id}`, { method: "DELETE" }));
                }}
              />
            ))}
          </ul>
        )}
      </div>

      {draft ? (
        <div className="card space-y-3 p-4">
          <p className="text-xs text-muted">
            «В системе» — сколько должно лежать на полке прямо сейчас: свободный остаток плюс товар,
            отложенный под заказы, которые ещё не отправлены. Считайте и отложенное тоже: после
            проведения остаток станет «посчитано минус отложенное». Если во время пересчёта что-то
            продали, проводите документ сразу после подсчёта, чтобы продажи не посчитались дважды.
          </p>
          {confirmPost && big.needsCheck && (
            <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" role="alert">
              <div className="font-semibold">Большое расхождение — проверьте перед проведением</div>
              {big.lines.length > 0 && (
                <ul className="space-y-0.5">
                  {big.lines.map((l) => (
                    <li key={l.id}>
                      {l.label}: было {l.expected}, посчитано {l.counted},{" "}
                      <b>
                        {l.counted - (l.expected ?? 0) > 0 ? "+" : ""}
                        {l.counted - (l.expected ?? 0)}
                      </b>
                    </li>
                  ))}
                </ul>
              )}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-gold"
                  checked={checkedBig}
                  onChange={(e) => setCheckedBig(e.target.checked)}
                />
                Проверил, расхождения верные
              </label>
            </div>
          )}
          {confirmPost ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1 text-sm">
                Провести? Остатки {count.items.length} поз. станут равны посчитанному.
              </span>
              <button
                className="btn btn-primary btn-sm"
                disabled={busy || (big.needsCheck && !checkedBig)}
                onClick={() => {
                  setConfirmPost(false);
                  run(
                    () => api<StockCount>(`${base}/post`, { method: "POST" }),
                    "Пересчёт проведён, остатки исправлены",
                  );
                }}
              >
                Да, провести
              </button>
              <button
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setConfirmPost(false);
                  setCheckedBig(false);
                }}
              >
                Нет
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                className="btn btn-primary flex-1 py-3"
                disabled={busy || count.items.length === 0}
                onClick={() => setConfirmPost(true)}
              >
                Провести пересчёт
              </button>
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={() => {
                  if (!confirm("Удалить этот пересчёт?")) return;
                  run(async () => {
                    await api(base, { method: "DELETE" });
                    router.replace("/admin/inventory");
                  });
                }}
              >
                Удалить
              </button>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">
          Проведена {count.posted_at ? dateTime(count.posted_at) : ""}
          {count.posted_by_email ? ` · ${count.posted_by_email}` : ""}. «В системе» — остаток до
          проведения.
        </p>
      )}
    </div>
  );
}

function NoteField({ count, onSaved }: { count: StockCount; onSaved: (c: StockCount) => void }) {
  const [note, setNote] = useState(count.note ?? "");
  const [busy, setBusy] = useState(false);
  if (count.status !== "draft") {
    return count.note ? <p className="text-sm">Комментарий: {count.note}</p> : null;
  }
  const save = async () => {
    setBusy(true);
    try {
      onSaved(
        await api<StockCount>(`/admin/counts/${count.id}`, {
          method: "PATCH",
          body: { note },
        }),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="block min-w-0 flex-1">
        <span className="label">Что пересчитываем</span>
        <input
          className="input"
          placeholder="Например: витрина, склад, бренд Chanel"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {note !== (count.note ?? "") && (
        <button className="btn btn-outline btn-sm" disabled={busy} onClick={save}>
          Сохранить
        </button>
      )}
    </div>
  );
}

function CountRow({
  line,
  draft,
  highlight,
  disabled,
  onChange,
  onDelete,
}: {
  line: CountLine;
  draft: boolean;
  highlight: boolean;
  disabled: boolean;
  onChange: (counted: number) => void;
  onDelete: () => void;
}) {
  const [value, setValue] = useState(String(line.counted));
  const commit = () => {
    const n = Number(value);
    if (value !== "" && Number.isInteger(n) && n >= 0 && n !== line.counted) onChange(n);
    else setValue(String(line.counted));
  };
  const diff = line.expected === null ? null : line.counted - line.expected;

  return (
    <li className={`flex flex-wrap items-center gap-3 py-3 ${highlight ? "bg-emerald-50" : ""}`}>
      <div className="min-w-0 flex-1 basis-60">
        <div className="font-semibold">{line.label}</div>
        {line.sku && <div className="text-xs text-muted">{line.sku}</div>}
      </div>
      <div className="text-sm text-muted">
        В системе: <span className="tabular-nums">{line.expected ?? "—"}</span>
        {!!line.reserved && <span className="block text-xs">из них в заказах: {line.reserved}</span>}
      </div>
      {draft ? (
        <label className="flex items-center gap-1 text-xs text-muted">
          Посчитано
          <input
            className="input w-20 px-2 py-1 text-right"
            inputMode="numeric"
            value={value}
            disabled={disabled}
            onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && commit()}
          />
        </label>
      ) : (
        <div className="text-sm">
          Посчитано: <b className="tabular-nums">{line.counted}</b>
        </div>
      )}
      <span
        className={`w-16 text-right font-semibold tabular-nums ${
          diff === null || diff === 0 ? "text-muted" : diff < 0 ? "text-red-600" : "text-emerald-700"
        }`}
      >
        {diff === null ? "" : diff > 0 ? `+${diff}` : diff}
      </span>
      {draft && (
        <button
          className="text-muted hover:text-red-600"
          disabled={disabled}
          onClick={onDelete}
          aria-label="Убрать строку"
        >
          <TrashIcon width={16} height={16} />
        </button>
      )}
    </li>
  );
}

const PIN_MS = 4000;
const MISSING_REFRESH_MS = 3000;

/** A section with its parents («Женское › Тестеры»): two «Тестеры» are told apart. */
function sectionPaths(sections: MissingScope[]): (c: MissingScope) => string {
  const byId = new Map(sections.map((c) => [c.id, c]));
  return (c) => {
    const names = [c.name];
    let parent = c.parent_id != null ? byId.get(c.parent_id) : undefined;
    for (let depth = 0; parent && depth < 10; depth++) {
      names.unshift(parent.name);
      parent = parent.parent_id != null ? byId.get(parent.parent_id) : undefined;
    }
    return names.join(" › ");
  };
}

/**
 * «Что не отсканировано»: pick a brand or a section, see the volumes the shop thinks are on the
 * shelf that the count has no line for, and add them as counted 0 (not found) in one go.
 */
function MissingPanel({
  countId,
  lines,
  onAdded,
}: {
  countId: number;
  lines: number;
  onAdded: (c: StockCount, n: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Counted again when the count gains lines, after a pause in scanning: each read goes over
  // the whole catalog, too much for every beep of a fast scanner.
  const [seen, setSeen] = useState(lines);
  useEffect(() => {
    if (seen === lines) return;
    const timer = setTimeout(() => setSeen(lines), MISSING_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [lines, seen]);
  const scopes = useApi<MissingScopes>(open ? `/admin/counts/${countId}/missing/scopes` : null, {
    query: { lines: seen },
  });

  const [kind, id] = scope.split(":");
  const query = kind === "brand" ? { brand_id: Number(id) } : kind === "category" ? { category_id: Number(id) } : null;
  const found = useApi<MissingLine[]>(query ? `/admin/counts/${countId}/missing` : null, {
    query: { ...query, lines: seen },
  });
  // What «Добавить их с 0» just added, until the list is read again.
  const [added, setAdded] = useState<string | null>(null);
  const key = JSON.stringify([scope, seen]);
  const items = added === key ? [] : (found.data ?? null);

  const addAll = async () => {
    if (!items?.length) return;
    if (!confirm(`Добавить ${items.length} поз. с количеством 0? Их остаток после проведения станет 0 (минус отложенное под заказы).`)) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api<StockCount>(`/admin/counts/${countId}/zero-lines`, {
        body: { variant_ids: items.map((i) => i.variant_id) },
      });
      onAdded(c, items.length);
      setSeen(c.items.length);
      setAdded(JSON.stringify([scope, c.items.length]));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(true)}>
        Что не отсканировано
      </button>
    );
  }
  const sections = scopes.data?.categories ?? [];
  const path = sectionPaths(sections);
  return (
    <div className="card space-y-3 p-4" data-testid="missing-panel">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-serif text-xl font-semibold">Что не отсканировано</h2>
        <button type="button" className="ml-auto text-sm text-muted underline" onClick={() => setOpen(false)}>
          Скрыть
        </button>
      </div>
      <p className="text-xs text-muted">
        Товары бренда или раздела, которые по системе есть на полке (остаток плюс отложенное под заказы), а в этом
        пересчёте их нет. Минусы сюда не попадают.
      </p>
      {scopes.error && <ErrorBox>{scopes.error.message}</ErrorBox>}
      <label className="block max-w-md">
        <span className="label">Бренд или раздел</span>
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="">— выберите —</option>
          {scopes.data && scopes.data.brands.length + sections.length === 0 && (
            <option disabled>Всё, что есть по системе, уже посчитано</option>
          )}
          {sections.length > 0 && (
            <optgroup label="Разделы">
              {sections.map((c) => (
                <option key={`c${c.id}`} value={`category:${c.id}`}>
                  {path(c)} — {c.missing}
                </option>
              ))}
            </optgroup>
          )}
          {scopes.data && scopes.data.brands.length > 0 && (
            <optgroup label="Бренды">
              {scopes.data.brands.map((b) => (
                <option key={`b${b.id}`} value={`brand:${b.id}`}>
                  {b.name} — {b.missing}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      {error && <ErrorBox>{error}</ErrorBox>}
      {found.error && <ErrorBox>{found.error.message}</ErrorBox>}
      {query && !items && !found.error && <Spinner />}
      {items && items.length === 0 && query && <p className="text-sm text-muted">Здесь всё отсканировано.</p>}
      {items && items.length > 0 && (
        <>
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {items.map((m) => (
              <li key={m.variant_id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  {m.label}
                  {m.sku && <span className="text-xs text-muted"> · {m.sku}</span>}
                </span>
                <span className="text-muted">в системе {m.expected} шт.</span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void addAll()}>
            Добавить их с 0 · {items.length} поз.
          </button>
        </>
      )}
    </div>
  );
}
