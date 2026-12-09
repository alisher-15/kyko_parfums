"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  CardSuggestionPanel,
  choiceBody,
  choiceFor,
  type SuggestionChoice,
} from "@/components/admin/CardSuggestionPanel";
import { ErrorBox, Field, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { categoryOptions } from "@/lib/categories";
import { GENDER_LABELS } from "@/lib/format";
import type { AdminCategory, CardDraft, CardSuggestion, Gender, NewCardResult } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

/**
 * A card made right under a price list line (or an unknown barcode) that no product on the site
 * matches: the line is read into a brand, a name, a type and a volume, the site says what it
 * already has that looks alike, and one button makes the product and links the line to it.
 */
export function NewCardForm({
  line,
  barcode,
  supplierId,
  onCreated,
  onCancel,
  onLink,
  suggestion,
}: {
  line: string;
  barcode: string | null;
  supplierId: number | null;
  onCreated: (made: NewCardResult) => Promise<void> | void;
  onCancel: () => void;
  /** The line is the site's product already: link it instead of making a second one. */
  onLink?: (variantId: number) => Promise<void> | void;
  /** Already asked for by «Подобрать фото для всех»: not asked again. */
  suggestion?: CardSuggestion | null;
}) {
  const draft = useApi<CardDraft>("/admin/cards/draft", { body: { line, barcode } });
  if (draft.error) return <ErrorBox>{draft.error.message}</ErrorBox>;
  if (!draft.data) return <Spinner />;
  return (
    <Form
      draft={draft.data}
      line={line}
      supplierId={supplierId}
      onCreated={onCreated}
      onCancel={onCancel}
      onLink={onLink}
      preloaded={suggestion ?? null}
    />
  );
}

function Form({
  draft,
  line,
  supplierId,
  onCreated,
  onCancel,
  onLink,
  preloaded,
}: {
  preloaded: CardSuggestion | null;
  draft: CardDraft;
  line: string;
  supplierId: number | null;
  onCreated: (made: NewCardResult) => Promise<void> | void;
  onCancel: () => void;
  onLink?: (variantId: number) => Promise<void> | void;
}) {
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const [brand, setBrand] = useState(draft.brand);
  const [name, setName] = useState(draft.name);
  const [type, setType] = useState(draft.type ?? "");
  const [gender, setGender] = useState<Gender | "">(draft.gender ?? "");
  const [categoryId, setCategoryId] = useState("");
  const [volume, setVolume] = useState(draft.volume_ml ? String(draft.volume_ml) : "");
  const [tester, setTester] = useState(draft.tester);
  const [code, setCode] = useState(draft.barcode ?? "");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameTouched, setNameTouched] = useState(false);
  // The line is the site's volume already: nothing to suggest.
  const wanted = draft.variant_id == null;
  const [suggestion, setSuggestion] = useState<CardSuggestion | null>(preloaded);
  const [choice, setChoice] = useState<SuggestionChoice>(() =>
    choiceFor(preloaded?.card ?? null, preloaded?.candidates[0]?.confidence),
  );

  // A chosen fragrance fills what the line didn't say; a name typed by hand stays.
  const take = (c: SuggestionChoice) => {
    setChoice(c);
    const card = c.card;
    if (!card || draft.product) return;
    if (!nameTouched && card.source === "parfumo") setName(card.name);
    if (card.gender) setGender((g) => g || card.gender || "");
    if (card.type) setType((t) => t || card.type || "");
  };

  useEffect(() => {
    if (!wanted || preloaded) return;
    let cancelled = false;
    api<CardSuggestion>("/admin/cards/suggest", { body: { line, barcode: draft.barcode } })
      .then((s) => {
        if (cancelled) return;
        setSuggestion(s);
        if (s.card) take(choiceFor(s.card, s.candidates[0]?.confidence));
      })
      .catch((e: unknown) => {
        if (!cancelled) setSuggestion({ enabled: true, candidates: [], card: null, error: String(e) });
      });
    return () => {
      cancelled = true;
    };
    // Asked once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sections = tree.data ? categoryOptions(tree.data) : [];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const made = await api<NewCardResult>("/admin/cards", {
        body: {
          supplier_id: supplierId,
          line: supplierId ? line : null,
          brand: brand.trim(),
          name: name.trim(),
          type: type.trim() || null,
          gender: gender || null,
          category_id: categoryId ? Number(categoryId) : null,
          volume_ml: volume ? Number(volume) : null,
          tester,
          barcode: code.trim() || null,
          retail_price: price ? Number(price) : null,
          ...choiceBody(choice),
        },
      });
      await onCreated(made);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const linkExisting = async () => {
    if (!onLink || draft.variant_id == null) return;
    setBusy(true);
    setError(null);
    try {
      await onLink(draft.variant_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-line bg-cream/40 p-3">
      <div className="text-sm font-semibold">Новая карточка из строки прайса</div>

      {draft.variant_id != null && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <div>
            Такой товар на сайте уже есть: <b>{draft.variant_label}</b>. Создавать второй не нужно.
          </div>
          {onLink && (
            <button type="button" className="btn btn-gold btn-sm" disabled={busy} onClick={linkExisting}>
              Привязать к нему
            </button>
          )}
        </div>
      )}
      {draft.barcode_owner && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          Штрихкод {draft.barcode} уже у товара <b>{draft.barcode_owner}</b>: карточка с ним не создастся.
        </div>
      )}
      {draft.product && draft.variant_id == null && (
        <div className="rounded-lg border border-line bg-white p-3 text-sm">
          Товар <Link href={`/admin/products/${draft.product.product_id}`} className="font-medium hover:text-gold">{draft.product.label}</Link>{" "}
          уже есть{draft.product.volumes.length > 0 && ` (${draft.product.volumes.join(", ")})`}: к нему добавится
          новый объём, второго товара не будет.
        </div>
      )}
      {!draft.product && draft.similar.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          Похожие товары на сайте — проверьте, что это не он:
          <ul className="mt-1 space-y-0.5">
            {draft.similar.map((s) => (
              <li key={s.product_id}>
                <Link href={`/admin/products/${s.product_id}`} className="font-medium hover:text-gold">
                  {s.label}
                </Link>
                {s.volumes.length > 0 && <span className="text-muted"> · {s.volumes.join(", ")}</span>}
              </li>
            ))}
          </ul>
          Если это он, закройте форму и нажмите «Привязать».
        </div>
      )}

      {wanted && (
        <CardSuggestionPanel
          suggestion={suggestion}
          loading={!suggestion}
          choice={choice}
          onChoice={take}
          barcode={draft.barcode}
        />
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Field label="Бренд" hint={draft.brand_id == null ? "Такого бренда нет: он создастся" : undefined}>
          <input className="input" required value={brand} onChange={(e) => setBrand(e.target.value)} />
        </Field>
        <Field label="Название" hint={name !== draft.name ? `Из прайса: ${draft.name}` : undefined}>
          <input
            className="input"
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNameTouched(true);
            }}
          />
        </Field>
        <Field label="Раздел" hint="Без раздела карточка попадёт в первый раздел парфюмерии">
          <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">— по умолчанию —</option>
            {sections.map((c) => (
              <option key={c.id} value={c.id}>
                {"   ".repeat(c.depth)}
                {c.label.trim()}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Тип">
          <input className="input" list="card-types" value={type} onChange={(e) => setType(e.target.value)} />
          <datalist id="card-types">
            {TYPES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </Field>
        <Field label="Пол">
          <select className="input" value={gender} onChange={(e) => setGender(e.target.value as Gender | "")}>
            <option value="">— не указан —</option>
            {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
              <option key={g} value={g}>
                {GENDER_LABELS[g]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Объём, мл">
          <input
            className="input"
            type="number"
            min={1}
            inputMode="numeric"
            value={volume}
            onChange={(e) => setVolume(e.target.value)}
          />
        </Field>
        <Field label="Штрихкод">
          <input className="input" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
        <Field label="Цена на сайте, ₸" hint="Пусто — карточка скрыта, цену поставите потом">
          <input
            className="input"
            type="number"
            min={0}
            inputMode="numeric"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" checked={tester} onChange={(e) => setTester(e.target.checked)} />
          Тестер
        </label>
      </div>
      <p className="text-xs text-muted">
        Себестоимость возьмётся из этого прайса, когда вы его примените. Остаток 0: товар появится после приёмки.
      </p>
      {error && <ErrorBox>{error}</ErrorBox>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-gold btn-sm" disabled={busy || !brand.trim() || !name.trim()}>
          Создать и привязать
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}
