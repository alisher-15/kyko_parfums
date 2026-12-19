"use client";

import { useState } from "react";
import { Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { looksLikePastedLink } from "@/lib/suggestion-fill";
import type { CardSuggestion, FragranceCandidate, SuggestedCard } from "@/lib/types";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const CONFIDENCE: Record<FragranceCandidate["confidence"], { label: string; className: string }> = {
  high: { label: "Скорее всего он", className: "bg-emerald-100 text-emerald-800" },
  medium: { label: "Похоже, проверьте", className: "bg-amber-100 text-amber-800" },
  low: { label: "Не уверен, проверьте", className: "bg-gray-100 text-gray-700" },
};

/** The suggestion's own words for the card: what «Создать» sends with the photo and the facts. */
export interface SuggestionChoice {
  card: SuggestedCard | null;
  /** The fragrance is surely this one (not a low guess), or the owner ticked something of it. */
  sure: boolean;
  usePhoto: boolean;
  useFacts: boolean;
  description: string;
  topNotes: string;
  midNotes: string;
  baseNotes: string;
  group: string;
}

/** Notes, a group or a description to take: a Parfumo page, or a Fragrantica link whose
 * fragrance was found on Parfumo. */
export function hasFacts(card: SuggestedCard | null): boolean {
  return !!card && !!(card.description || card.top_notes || card.mid_notes || card.base_notes || card.group);
}

export function choiceFor(card: SuggestedCard | null, confidence?: FragranceCandidate["confidence"]): SuggestionChoice {
  // A low guess is shown but not taken unless the owner ticks it.
  const sure = !!card && (card.barcode_match || confidence !== "low");
  return {
    card,
    sure,
    usePhoto: sure && !!card?.image_url,
    useFacts: sure && hasFacts(card),
    description: card?.description ?? "",
    topNotes: card?.top_notes ?? "",
    midNotes: card?.mid_notes ?? "",
    baseNotes: card?.base_notes ?? "",
    group: card?.group ?? "",
  };
}

/** What the card body gets from a choice (fields of POST /admin/cards). */
export function choiceBody(c: SuggestionChoice) {
  return {
    image_url: c.card && c.usePhoto ? c.card.image_url : null,
    description: c.useFacts ? c.description.trim() || null : null,
    top_notes: c.useFacts ? c.topNotes.trim() || null : null,
    mid_notes: c.useFacts ? c.midNotes.trim() || null : null,
    base_notes: c.useFacts ? c.baseNotes.trim() || null : null,
    group: c.useFacts ? c.group.trim() || null : null,
  };
}

/**
 * «Фото и описание» of a card made from a price list line: the fragrance the line most likely
 * is (Parfumo), its photo and its notes and description in the shop's words. Another suggestion
 * or a pasted Parfumo / Fragrantica link replaces it. Nothing is written until «Создать».
 * A Fragrantica link brings its photo; its notes come from the same fragrance on Parfumo when
 * the server found it surely, else the owner picks it from `matches`.
 */
export function CardSuggestionPanel({
  suggestion,
  loading,
  choice,
  onChoice,
  barcode,
  factsInForm = false,
  hasPhoto = false,
  idle,
}: {
  suggestion: CardSuggestion | null;
  loading: boolean;
  choice: SuggestionChoice;
  onChoice: (c: SuggestionChoice) => void;
  barcode: string | null;
  /** A new product's form: the notes and description go into the form's own fields (no copy
   * of them here). */
  factsInForm?: boolean;
  /** The form has a photo of its own: taking the suggestion's replaces it. */
  hasPhoto?: boolean;
  /** Said while nothing was looked for yet (a new product's form without a brand and name). */
  idle?: string;
}) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<"page" | "fragrantica">("page");

  if (suggestion && !suggestion.enabled) return null;

  const pick = async (url: string, confidence?: FragranceCandidate["confidence"], factsUrl?: string) => {
    setBusy(true);
    setError(null);
    setReading(/fragrantica/i.test(url) ? "fragrantica" : "page");
    try {
      const card = await api<SuggestedCard>("/admin/cards/suggest/source", {
        body: { url, barcode, facts_url: factsUrl ?? null },
      });
      // A Parfumo match the owner picked for a Fragrantica link: as sure as the link itself.
      onChoice(choiceFor(card, factsUrl ? "high" : (confidence ?? "medium")));
      setLink("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const typed = (value: string) => {
    const pasted = looksLikePastedLink(link, value);
    setLink(value);
    if (pasted && !busy) void pick(value.trim());
  };

  const card = choice.card;
  const top = suggestion?.candidates[0];
  const confidence = card?.barcode_match
    ? { label: "Совпал штрихкод", className: CONFIDENCE.high.className }
    : top && card && top.url === card.url
      ? CONFIDENCE[top.confidence]
      : card
        ? { label: "Выбран вами", className: CONFIDENCE.medium.className }
        : null;
  // A tick switched on makes a low guess the owner's choice.
  const set = (patch: Partial<SuggestionChoice>) =>
    onChoice({ ...choice, ...patch, sure: choice.sure || !!patch.usePhoto || !!patch.useFacts });

  return (
    <div className="space-y-3 rounded-lg border border-line bg-white p-3 text-sm">
      <div className="font-semibold">Фото и описание из базы ароматов</div>
      {loading && <Spinner label="Ищу аромат на Parfumo… Первый поиск может занять до минуты" />}
      {suggestion?.error && <div className="text-amber-800">{suggestion.error}</div>}
      {!loading && !suggestion && !card && idle && <div className="text-muted">{idle}</div>}
      {!loading && suggestion && !card && !suggestion.candidates.length && (
        <div className="text-muted">
          Такой аромат не нашёлся. Вставьте ссылку на него с Parfumo или Fragrantica.
        </div>
      )}

      {card && (
        <div className="flex flex-wrap gap-3">
          {card.image_url && (
            // The database's own photo, shown as it is until «Создать» takes it into the shop.
             
            <img
              src={card.image_url}
              alt=""
              className="h-28 w-28 shrink-0 rounded border border-line bg-white object-contain"
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div>
              <a href={card.url} target="_blank" rel="noreferrer" className="font-medium hover:text-gold">
                {card.brand} {card.name}
              </a>
              <span className="text-muted">
                {[card.type, card.year, card.source === "fragrantica" ? "Fragrantica" : "Parfumo"]
                  .filter(Boolean)
                  .map((x) => ` · ${x}`)
                  .join("")}
              </span>
            </div>
            {confidence && (
              <span className={`inline-block rounded px-2 py-0.5 text-xs ${confidence.className}`}>
                {confidence.label}
              </span>
            )}
            {card.accords.length > 0 && <div className="text-xs text-muted">{card.accords.join(", ")}</div>}
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
              {card.image_url && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={choice.usePhoto}
                    onChange={(e) => set({ usePhoto: e.target.checked })}
                  />
                  {hasPhoto ? "Взять фото вместо загруженного" : "Взять фото"}
                </label>
              )}
              {hasFacts(card) && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={choice.useFacts}
                    onChange={(e) => set({ useFacts: e.target.checked })}
                  />
                  Взять ноты и описание
                </label>
              )}
            </div>
          </div>
        </div>
      )}

      {card?.source === "fragrantica" && card.facts_url && (
        <p className="text-xs text-muted">
          Фото — с Fragrantica, ноты и описание — со страницы этого же аромата на Parfumo:{" "}
          <a href={card.facts_url} target="_blank" rel="noreferrer" className="underline hover:text-gold">
            {card.facts_name}
          </a>
          . Fragrantica не пускает серверы на свои страницы.
        </p>
      )}
      {card?.source === "fragrantica" && card.facts_note && (
        <div className="text-amber-800">{card.facts_note}</div>
      )}
      {card?.source === "fragrantica" && !!card.matches?.length && (
        <div className="space-y-1">
          <div className="text-xs text-muted">Это он на Parfumo? Нажмите, чтобы взять его ноты и описание:</div>
          <div className="flex flex-wrap gap-2">
            {card.matches.map((m) => (
              <button
                key={m.url}
                type="button"
                className="btn btn-outline btn-sm"
                disabled={busy}
                onClick={() => void pick(card.url, undefined, m.url)}
              >
                {m.brand} {m.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {card && choice.useFacts && !card.top_notes && !card.mid_notes && !card.base_notes && (
        <p className="text-xs text-muted">
          На странице аромата нет пирамиды нот: впишите ноты сами или оставьте поля пустыми.
        </p>
      )}
      {card && choice.useFacts && factsInForm && (
        <p className="text-xs text-muted">Ноты, группа и описание вписаны в поля товара ниже: поправьте их там.</p>
      )}
      {card && choice.useFacts && !factsInForm && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs text-muted">Верхние ноты</span>
            <input className="input" value={choice.topNotes} onChange={(e) => set({ topNotes: e.target.value })} />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted">Ноты сердца</span>
            <input className="input" value={choice.midNotes} onChange={(e) => set({ midNotes: e.target.value })} />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted">Базовые ноты</span>
            <input className="input" value={choice.baseNotes} onChange={(e) => set({ baseNotes: e.target.value })} />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted">Группа ароматов</span>
            <input className="input" value={choice.group} onChange={(e) => set({ group: e.target.value })} />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-xs text-muted">Описание (наш текст, можно поправить)</span>
            <textarea
              className="input min-h-20"
              value={choice.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </label>
        </div>
      )}

      {suggestion && suggestion.candidates.length > 1 && (
        <div className="space-y-1">
          <div className="text-xs text-muted">Другие варианты:</div>
          <div className="flex flex-wrap gap-2">
            {suggestion.candidates
              .filter((c) => c.url !== card?.url)
              .map((c) => (
                <button
                  key={c.url}
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={busy}
                  onClick={() => void pick(c.url, c.confidence)}
                >
                  {c.brand} {c.name}
                </button>
              ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input min-w-0 flex-1"
          placeholder="Ссылка на аромат: parfumo.com или fragrantica.com"
          aria-label="Ссылка на аромат"
          value={link}
          onChange={(e) => typed(e.target.value)}
          onKeyDown={(e) => {
            // Enter takes the link and never sends the form around the panel.
            if (e.key !== "Enter") return;
            e.preventDefault();
            if (link.trim() && !busy) void pick(link.trim());
          }}
        />
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={busy || !link.trim()}
          onClick={() => void pick(link.trim())}
        >
          Взять по ссылке
        </button>
      </div>
      {busy && (
        <Spinner
          label={
            reading === "fragrantica"
              ? "Читаю ссылку и ищу этот аромат на Parfumo… Первый раз может занять до минуты"
              : "Читаю страницу аромата…"
          }
        />
      )}
      {error && <div className="text-red-700">{error}</div>}
      <p className="text-xs text-muted">
        Фото и описание проверьте сами: подсказка может ошибиться. Ноты и описание сайт пишет своими
        словами, текст с чужих сайтов не копируется.
      </p>
    </div>
  );
}
