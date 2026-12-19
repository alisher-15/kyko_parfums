"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CardSuggestionPanel, choiceFor, type SuggestionChoice } from "@/components/admin/CardSuggestionPanel";
import { api } from "@/lib/api";
import { FILL_LABELS, searchKey, type FillKey } from "@/lib/suggestion-fill";
import type { CardDraft, CardSuggestion } from "@/lib/types";
import { useApi } from "@/lib/use-api";

// Typing pauses this long before the name is looked for (and the site's products checked).
const PAUSE_MS = 900;

/**
 * A new product's «Фото и описание из базы ароматов», as under a supplier's price line: the
 * fragrance «бренд название» most likely is (looked for by itself once both are typed), other
 * guesses, and a pasted Parfumo or Fragrantica link. The choice goes up to the form (`onChoice`),
 * which writes its facts into its own empty fields and takes the photo at «Создать». Also says
 * when the site already has this product or similar ones (as the price line's card does), with
 * the fragrance database switched off too.
 */
export function NewProductSuggestion({
  brand,
  name,
  type,
  barcode,
  choice,
  onChoice,
  kept,
  onReplace,
  hasPhoto,
  brandNote,
  nameIsSuggestion = false,
  fragrance = true,
}: {
  /** The brand's name as the shop spells it ("" while none is picked). */
  brand: string;
  name: string;
  type: string;
  /** The first volume's barcode: a fragrance page that has it is this fragrance for sure. */
  barcode: string;
  choice: SuggestionChoice;
  onChoice: (c: SuggestionChoice) => void;
  /** Fields the owner filled that the suggestion would say otherwise. */
  kept: FillKey[];
  onReplace: () => void;
  hasPhoto: boolean;
  brandNote: string | null;
  /** The name is the one the suggestion wrote (a link was taken): not looked for again. */
  nameIsSuggestion?: boolean;
  /** A perfume: the fragrance database is asked (other sections only get the duplicate check). */
  fragrance?: boolean;
}) {
  const status = useApi<CardSuggestion>("/admin/cards/suggest");
  const enabled = !!status.data?.enabled && fragrance;
  const key = searchKey(brand, name, type, barcode);
  const [suggestion, setSuggestion] = useState<CardSuggestion | null>(null);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState<string | null>(null);
  // The owner picked another fragrance or pasted a link: a new name is not looked for by itself.
  const [manual, setManual] = useState(false);
  const [draft, setDraft] = useState<{ key: string; draft: CardDraft } | null>(null);
  const run = useRef(0);
  // The newest duplicate check only: an older answer never hides or replaces its warning.
  const checks = useRef(0);
  // The effect's timer reads the latest of these, not the ones of the render that started it.
  const latest = useRef({ onChoice, manual, searched, enabled, nameIsSuggestion });
  useLayoutEffect(() => {
    latest.current = { onChoice, manual, searched, enabled, nameIsSuggestion };
  });

  const search = async (k: string, b: string, n: string, t: string, code: string) => {
    const id = ++run.current;
    setSearched(k);
    setLoading(true);
    try {
      const s = await api<CardSuggestion>("/admin/cards/suggest", {
        body: { line: `${b} ${n} ${t}`.trim().slice(0, 512), brand: b, name: n, type: t || null, barcode: code || null },
      });
      if (id !== run.current || latest.current.manual) return;
      setSuggestion(s);
      latest.current.onChoice(choiceFor(s.card, s.candidates[0]?.confidence));
    } catch (err) {
      if (id !== run.current) return;
      setSuggestion({ enabled: true, candidates: [], card: null, error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (id === run.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!key) return;
    const b = brand.trim();
    const n = name.trim();
    const t = type.trim();
    const code = barcode.replace(/\s/g, "");
    const timer = setTimeout(() => {
      const check = ++checks.current;
      // What the site already has: the same product, or similar names (a wrong or dirty answer
      // only hides the warning).
      api<CardDraft>("/admin/cards/draft", { body: { line: `${b} ${n} ${t}`.trim().slice(0, 512), barcode: code || null } })
        .then((d) => {
          if (check === checks.current) setDraft({ key, draft: d });
        })
        .catch(() => {
          if (check === checks.current) setDraft(null);
        });
      const now = latest.current;
      if (now.enabled && !now.manual && !now.nameIsSuggestion && now.searched !== key) void search(key, b, n, t, code);
    }, PAUSE_MS);
    return () => clearTimeout(timer);
    // The key holds brand, name, type and barcode; `enabled` starts the first search once known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);

  const picked = (c: SuggestionChoice) => {
    if (c.card?.url !== choice.card?.url) setManual(true);
    // A link may take long to read: the form's newest `take`, not the one of when it started.
    latest.current.onChoice(c);
  };

  const shown = draft && draft.key === key ? draft.draft : null;
  const similar = shown ? shown.similar.filter((s) => s.product_id !== shown.product?.product_id) : [];

  return (
    <div className="space-y-3">
      {shown?.product && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="new-product-exists">
          Такой товар уже есть:{" "}
          <Link href={`/admin/products/${shown.product.product_id}`} target="_blank" className="font-semibold hover:text-gold">
            {shown.product.label}
          </Link>
          {shown.product.volumes.length > 0 && ` (${shown.product.volumes.join(", ")})`}. Новый объём добавьте в
          его карточке: второй такой же товар не нужен.
        </div>
      )}
      {shown?.barcode_owner && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          Штрихкод {shown.barcode} уже у товара <b>{shown.barcode_owner}</b>: второму товару его не добавить.
        </div>
      )}
      {similar.length > 0 && (
        <div className="rounded-lg border border-line bg-white p-3 text-sm" data-testid="new-product-similar">
          Похожие товары на сайте — проверьте, что это не он:
          <ul className="mt-1 space-y-1">
            {similar.map((s) => (
              <li key={s.product_id}>
                <Link href={`/admin/products/${s.product_id}`} target="_blank" className="font-medium hover:text-gold">
                  {s.label}
                </Link>
                {s.volumes.length > 0 && <span className="text-muted"> · {s.volumes.join(", ")}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {enabled && (
        <>
          <CardSuggestionPanel
            suggestion={suggestion}
            loading={loading}
            choice={choice}
            onChoice={picked}
            barcode={barcode.replace(/\s/g, "") || null}
            factsInForm
            hasPhoto={hasPhoto}
            idle="Впишите бренд и название — аромат найдётся сам. Или вставьте ссылку на него с Parfumo или Fragrantica."
          />
          {manual && !nameIsSuggestion && key && key !== searched && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => {
                setManual(false);
                void search(key, brand.trim(), name.trim(), type.trim(), barcode.replace(/\s/g, ""));
              }}
            >
              Найти по «{brand.trim()} {name.trim()}»
            </button>
          )}
          {brandNote && <p className="text-sm text-amber-800">{brandNote}</p>}
          {kept.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">
                Не заменено, вы заполнили сами: {kept.map((k) => FILL_LABELS[k]).join(", ")}.
              </span>
              <button type="button" className="btn btn-outline btn-sm" onClick={onReplace}>
                Заменить из подсказки
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
