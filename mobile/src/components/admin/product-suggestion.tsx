import { useState } from "react";
import { View } from "react-native";
import { CardSuggestionPanel, choiceFor, type SuggestionChoice } from "./card-suggestion";
import { Toggle } from "./kit";
import { Button, Muted, Notice, Txt } from "@/components/ui";
import type { AdminProduct, CardSuggestion } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/queries";
import { fonts } from "@/theme";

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
 * «Фото и описание из базы ароматов» in the card of a product the shop has (the site's
 * ProductSuggestion): the suggestion for «бренд название», and what to take from it. Only empty
 * fields are filled by default; a filled one is replaced only when its «заменить» is switched on.
 * Hidden on a server that makes no suggestions.
 */
export function ProductSuggestion({
  product,
  beforeApply,
  onApplied,
}: {
  product: AdminProduct;
  /** Asked before saving (the card's form has unsaved edits that the reload would drop). */
  beforeApply?: () => Promise<boolean>;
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
    setSuggestion(null);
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
    } catch (e) {
      setSuggestion({ enabled: true, candidates: [], card: null, error: errorText(e) });
    }
  };

  const have = current(product);
  const give = offered(choice);
  const keys = (Object.keys(LABELS) as Key[]).filter((k) => give[k] && give[k] !== have[k]);
  // An empty field is filled unless switched off; a filled one only when «заменить» is on.
  const taken = keys.filter((k) => (have[k] ? replace.has(k) : !skip.has(k)));
  const flip = (set: Set<Key>, k: Key, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(k);
    else next.delete(k);
    return next;
  };

  const apply = async () => {
    if (beforeApply && !(await beforeApply())) return;
    setBusy(true);
    setMsg(null);
    try {
      const body: Record<string, string> = {};
      for (const k of taken) {
        if (k === "image") {
          const photo = await api<{ url: string }>("/admin/cards/photo", {
            body: { image_url: give.image },
          });
          body.image_url = photo.url;
        } else body[k] = give[k];
      }
      await api(`/admin/products/${product.id}`, { method: "PATCH", body });
      setMsg({
        ok: true,
        text: `Сохранено: ${taken.map((k) => LABELS[k].toLowerCase()).join(", ")}`,
      });
      setReplace(new Set());
      setSkip(new Set());
      onApplied();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <Button
        small
        kind="outline"
        icon="sparkles-outline"
        title="Фото и описание из базы ароматов"
        onPress={() => void start()}
      />
    );

  return (
    <View style={{ gap: 10 }}>
      <CardSuggestionPanel
        suggestion={suggestion}
        loading={!suggestion}
        choice={choice}
        onChoice={setChoice}
        barcode={null}
      />
      {choice.card &&
        (keys.length === 0 ? (
          <Muted style={{ fontSize: 13 }}>
            Брать нечего: всё как в подсказке, или ничего не включено выше.
          </Muted>
        ) : (
          <View style={{ gap: 6 }}>
            <Txt style={{ fontFamily: fonts.sansSemi }}>Что записать в карточку</Txt>
            {keys.map((k) => (
              <Toggle
                key={k}
                label={`${LABELS[k]}: ${have[k] ? "заменить" : "заполнить"}`}
                hint={have[k] && k !== "image" ? `сейчас: ${have[k].slice(0, 120)}` : undefined}
                value={taken.includes(k)}
                onChange={(on) =>
                  have[k] ? setReplace(flip(replace, k, on)) : setSkip(flip(skip, k, !on))
                }
              />
            ))}
            <Button
              title={`Записать (${taken.length})`}
              loading={busy}
              disabled={taken.length === 0}
              onPress={() => void apply()}
            />
          </View>
        ))}
      {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
      <Button small kind="ghost" title="Скрыть" onPress={() => setOpen(false)} />
    </View>
  );
}
