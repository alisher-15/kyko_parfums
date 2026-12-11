"use client";

import { useState } from "react";
import { CardSuggestionPanel, choiceFor, type SuggestionChoice } from "@/components/admin/CardSuggestionPanel";
import { ErrorBox, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import type { AdminProduct, CardSuggestion } from "@/lib/types";
import { useApi } from "@/lib/use-api";

type UploadResult = { url: string };

type Key = "image" | "top_notes" | "mid_notes" | "base_notes" | "category" | "description";

const LABELS: Record<Key, string> = {
  image: "Фото",
  top_notes: "Верхние ноты",
  mid_notes: "Ноты сердца",
  base_notes: "Базовые ноты",
  category: "Группа ароматов",
  description: "Описание",
};

/** What a choice would put in each field; empty when it has nothing for it. */
function offered(c: SuggestionChoice): Record<Key, string> {
  return {
    image: c.card && c.usePhoto ? (c.card.image_url ?? "") : "",
    top_notes: c.useFacts ? c.topNotes.trim() : "",
    mid_notes: c.useFacts ? c.midNotes.trim() : "",
    base_notes: c.useFacts ? c.baseNotes.trim() : "",
    category: c.useFacts ? c.group.trim() : "",
    description: c.useFacts ? c.description.trim() : "",
  };
}

function current(p: AdminProduct): Record<Key, string> {
  return {
    image: p.image_url ?? "",
    top_notes: p.top_notes ?? "",
    mid_notes: p.mid_notes ?? "",
    base_notes: p.base_notes ?? "",
    category: p.category ?? "",
    description: p.description ?? "",
  };
}

/**
 * «Фото и описание из базы ароматов» in the card of a product the shop has: the suggestion for
 * «бренд название» (the same as for a card made from a price line), and what to take from it.
 * Only empty fields are filled by default; a filled one is replaced only when «заменить» is ticked.
 * Hidden on a server that makes no suggestions.
 */
export function ProductSuggestion({
  product,
  beforeApply,
  onApplied,
}: {
  product: AdminProduct;
  /** Asked before anything is written (unsaved edits in the form): false stops it. */
  beforeApply?: () => boolean;
  /** The product was saved: the caller reloads it (and its form). */
  onApplied: () => void;
}) {
  const status = useApi<CardSuggestion>("/admin/cards/suggest");
  const [open, setOpen] = useState(false);
  const [suggestion, setSuggestion] = useState<CardSuggestion | null>(null);
  const [choice, setChoice] = useState<SuggestionChoice>(() => choiceFor(null));
  const [replace, setReplace] = useState<Set<Key>>(new Set());
  const [skip, setSkip] = useState<Set<Key>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!status.data?.enabled) return null;

  const start = async () => {
    setOpen(true);
    setMsg(null);
    try {
      const s = await api<CardSuggestion>("/admin/cards/suggest", {
        body: {
          line: `${product.brand.name} ${product.name}`,
          brand: product.brand.name,
          name: product.name,
          type: product.type,
        },
      });
      setSuggestion(s);
      setChoice(choiceFor(s.card, s.candidates[0]?.confidence));
    } catch (err) {
      setSuggestion({ enabled: true, candidates: [], card: null, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const have = current(product);
  const give = offered(choice);
  const keys = (Object.keys(LABELS) as Key[]).filter((k) => give[k] && give[k] !== have[k]);
  // An empty field is filled unless unticked; a filled one only when «заменить» is ticked.
  const taken = keys.filter((k) => (have[k] ? replace.has(k) : !skip.has(k)));
  const flip = (set: Set<Key>, k: Key, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(k);
    else next.delete(k);
    return next;
  };

  const apply = async () => {
    if (beforeApply && !beforeApply()) return;
    setBusy(true);
    setMsg(null);
    try {
      const body: Record<string, string> = {};
      for (const k of taken) {
        if (k === "image") {
          const photo = await api<UploadResult>("/admin/cards/photo", { body: { image_url: give.image } });
          body.image_url = photo.url;
        } else body[k] = give[k];
      }
      await api(`/admin/products/${product.id}`, { method: "PATCH", body });
      setMsg({ ok: true, text: `Сохранено: ${taken.map((k) => LABELS[k].toLowerCase()).join(", ")}` });
      setReplace(new Set());
      setSkip(new Set());
      onApplied();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <button type="button" className="btn btn-outline btn-sm" onClick={() => void start()}>
        Фото и описание из базы ароматов
      </button>
    );

  return (
    <div className="card space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-serif text-xl font-semibold">Фото и описание из базы ароматов</h2>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpen(false)}>
          Скрыть
        </button>
      </div>
      <CardSuggestionPanel
        suggestion={suggestion}
        loading={!suggestion}
        choice={choice}
        onChoice={setChoice}
        barcode={null}
      />
      {choice.card && (
        <div className="space-y-2 text-sm">
          {keys.length === 0 ? (
            <p className="text-muted">Брать нечего: всё как в подсказке, или ничего не отмечено выше.</p>
          ) : (
            <>
              <div className="font-semibold">Что записать в карточку</div>
              {keys.map((k) => (
                <label key={k} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-gold"
                    checked={taken.includes(k)}
                    onChange={(e) =>
                      have[k] ? setReplace(flip(replace, k, e.target.checked)) : setSkip(flip(skip, k, !e.target.checked))
                    }
                  />
                  <span>
                    {LABELS[k]}: {have[k] ? <b>заменить</b> : "заполнить"}
                    {have[k] && k !== "image" && (
                      <span className="block text-xs text-muted">сейчас: {have[k].slice(0, 120)}</span>
                    )}
                  </span>
                </label>
              ))}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy || taken.length === 0}
                onClick={() => void apply()}
              >
                {busy ? "Сохраняем…" : `Записать (${taken.length})`}
              </button>
            </>
          )}
        </div>
      )}
      {msg && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}
    </div>
  );
}
