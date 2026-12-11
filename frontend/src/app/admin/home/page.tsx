"use client";

import Link from "next/link";
import { useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ErrorBox, Spinner, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { AUDIENCE_LABELS, homeBlockName } from "@/lib/home-blocks";
import type { AdminHomeBlock, HomeBlockAudience } from "@/lib/types";
import { useLeaveGuard } from "@/lib/leave-guard";
import { useApi } from "@/lib/use-api";

const AUDIENCES = Object.keys(AUDIENCE_LABELS) as HomeBlockAudience[];

const labelOf = (b: AdminHomeBlock) => homeBlockName(b.key, b.default_title);

/** Where a block's content is made: a link beside it in the list. */
const SOURCES: Partial<Record<string, { href: string; label: string }>> = {
  promotions: { href: "/admin/promotions", label: "Акции →" },
  choice: { href: "/admin/products?is_new=true", label: "Товары «Выбор Kyko» →" },
  brands: { href: "/admin/brands", label: "Бренды →" },
};

/** What the server takes: every block once, in the new order; empty texts and dates are none. */
function payload(rows: AdminHomeBlock[]) {
  return {
    blocks: rows.map((b) => ({
      key: b.key,
      hidden: b.hidden,
      title: b.titled ? b.title?.trim() || null : null,
      subtitle: b.titled ? b.subtitle?.trim() || null : null,
      starts_on: b.starts_on || null,
      ends_on: b.ends_on || null,
      audience: b.audience,
    })),
  };
}

/** Whether two lists of rows would be saved the same. */
function sameBody(a: AdminHomeBlock[], b: AdminHomeBlock[]) {
  return JSON.stringify(payload(a)) === JSON.stringify(payload(b));
}

/**
 * «Главная страница»: the order of the home page's blocks, which are shown, their headings and
 * hints, the days they run and who sees them. The site and the app read it from GET /api/home;
 * the search stays on top and is not a block. Changes go out together with «Сохранить».
 */
export default function AdminHomePage() {
  const { data, error } = useApi<AdminHomeBlock[]>("/admin/home-blocks");
  // The owner's edits until they are saved; the saved rows otherwise.
  const [draft, setDraft] = useState<AdminHomeBlock[] | null>(null);
  // The rows as last saved (or reset); the loaded rows until then.
  const [saved, setSaved] = useState<AdminHomeBlock[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const rows = draft ?? data;
  const base = saved ?? data;
  // Unsaved means what would be sent differs from what is saved: an edit undone by hand is not one.
  const dirty = draft !== null && base !== undefined && !sameBody(draft, base);
  // Unsaved changes: the browser asks before a reload, and a link of the site asks too.
  useLeaveGuard(dirty);

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!rows) return <Spinner />;

  const edit = (key: string, change: Partial<AdminHomeBlock>) => {
    setMsg(null);
    setDraft(rows.map((b) => (b.key === key ? { ...b, ...change } : b)));
  };
  const move = (index: number, by: -1 | 1) => {
    setMsg(null);
    const next = rows.slice();
    [next[index], next[index + by]] = [next[index + by], next[index]];
    setDraft(next);
  };

  const send = async (request: () => Promise<AdminHomeBlock[]>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const rows = await request();
      setDraft(rows);
      setSaved(rows);
      setMsg({ ok: true, text: done });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const wrong = rows.find((b) => b.starts_on && b.ends_on && b.starts_on > b.ends_on);
    if (wrong) {
      setMsg({ ok: false, text: `«${labelOf(wrong)}»: дата начала позже даты конца` });
      return;
    }
    void send(
      () => api<AdminHomeBlock[]>("/admin/home-blocks", { method: "PUT", body: payload(rows) }),
      "Сохранено. Главная уже обновилась.",
    );
  };

  const reset = () => {
    if (!confirm("Вернуть главную как было: порядок по умолчанию, все блоки показаны, свои заголовки и даты стёрты?")) {
      return;
    }
    void send(async () => {
      const answer = await api<unknown>("/admin/home-blocks/reset", { method: "POST" });
      // The reset answers with the rows; read them again if it doesn't.
      return Array.isArray(answer)
        ? (answer as AdminHomeBlock[])
        : api<AdminHomeBlock[]>("/admin/home-blocks");
    }, "Главная страница — как было.");
  };

  return (
    <div className="max-w-5xl space-y-4">
      <AdminHeader
        title="Главная страница"
        actions={
          <Link href="/" target="_blank" rel="noopener" className="btn btn-outline btn-sm">
            Открыть главную
          </Link>
        }
      />
      <p className="text-sm text-muted">
        Блоки главной сайта и приложения сверху вниз. Поиск всегда остаётся наверху. Пустой заголовок
        или подзаголовок — свой текст блока (он виден серым). Даты — с какого и по какой день
        включительно показывать блок; пусто — без срока. Блок, в котором сейчас нечего показать
        (нет тестеров, никто ничего не смотрел), сам не появляется.
      </p>

      {msg && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}

      <ol className="space-y-3">
        {rows.map((b, i) => {
          const label = labelOf(b);
          return (
            <li key={b.key}>
              <fieldset className={`card p-3 ${b.hidden ? "bg-stone-50" : ""}`}>
                <legend className="sr-only">{label}</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="w-6 text-sm text-muted">{i + 1}.</span>
                  <span aria-hidden className={`min-w-40 flex-1 font-serif text-lg font-semibold ${b.hidden ? "text-muted" : ""}`}>
                    {label}
                  </span>
                  {SOURCES[b.key] && (
                    <Link href={SOURCES[b.key]!.href} className="text-sm text-muted underline-offset-2 hover:text-ink hover:underline">
                      {SOURCES[b.key]!.label}
                    </Link>
                  )}
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!b.hidden} onChange={(e) => edit(b.key, { hidden: !e.target.checked })} />
                    Показывать
                  </label>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                    aria-label={`${label}: выше`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={i === rows.length - 1}
                    onClick={() => move(i, 1)}
                    aria-label={`${label}: ниже`}
                  >
                    ↓
                  </button>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto]">
                  <label className="block">
                    <span className="label">Заголовок</span>
                    <input
                      className="input disabled:bg-stone-100"
                      maxLength={120}
                      disabled={!b.titled}
                      placeholder={b.titled ? (b.default_title ?? "") : "Без заголовка"}
                      value={b.titled ? (b.title ?? "") : ""}
                      onChange={(e) => edit(b.key, { title: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="label">Подзаголовок</span>
                    <input
                      className="input disabled:bg-stone-100"
                      maxLength={200}
                      disabled={!b.titled}
                      placeholder={b.titled ? (b.default_subtitle ?? "") : "—"}
                      value={b.titled ? (b.subtitle ?? "") : ""}
                      onChange={(e) => edit(b.key, { subtitle: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="label">С</span>
                    <input
                      className="input min-w-0"
                      type="date"
                      value={b.starts_on ?? ""}
                      onChange={(e) => edit(b.key, { starts_on: e.target.value || null })}
                    />
                  </label>
                  <label className="block">
                    <span className="label">По</span>
                    <input
                      className="input min-w-0"
                      type="date"
                      value={b.ends_on ?? ""}
                      onChange={(e) => edit(b.key, { ends_on: e.target.value || null })}
                    />
                  </label>
                  <label className="block">
                    <span className="label">Кому</span>
                    <select
                      className="input w-auto"
                      value={b.audience}
                      onChange={(e) => edit(b.key, { audience: e.target.value as HomeBlockAudience })}
                    >
                      {AUDIENCES.map((a) => (
                        <option key={a} value={a}>
                          {AUDIENCE_LABELS[a]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>

      {/* While something is unsaved, «Сохранить» stays at the bottom of the screen. */}
      <div
        className={`flex flex-wrap items-center gap-2 ${
          dirty ? "sticky bottom-0 z-10 -mx-2 rounded-t-xl border border-line bg-white/95 p-3 shadow-lg backdrop-blur" : ""
        }`}
      >
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>
          Сохранить
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={reset}>
          Вернуть как было
        </button>
        {dirty && (
          <span className="text-sm text-muted">Изменения ещё не сохранены</span>
        )}
      </div>
    </div>
  );
}
