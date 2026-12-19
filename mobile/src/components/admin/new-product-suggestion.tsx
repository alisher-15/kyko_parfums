import { router } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { CardSuggestionPanel, choiceFor, type SuggestionChoice } from "./card-suggestion";
import { Button, Muted, Notice, Txt } from "@/components/ui";
import type { CardDraft, CardSuggestion } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { useApi } from "@/lib/queries";
import { FILL_LABELS, searchKey, type FillKey } from "@/lib/suggestion-fill";
import { fonts } from "@/theme";

// Typing pauses this long before the name is looked for (and the shop's products checked).
const PAUSE_MS = 900;

/**
 * A new product's «Фото и описание из базы ароматов», as under a supplier's price line: the
 * fragrance «бренд название» most likely is (looked for by itself once both are typed), other
 * guesses, and a pasted Parfumo or Fragrantica link. The choice goes up to the form
 * (`onChoice`), which writes its facts into its own empty fields and takes the photo at
 * «Создать». Also says when the shop already has this product or similar ones, with the
 * fragrance database switched off too. The same as the site's NewProductSuggestion.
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
  // The timer reads the latest of these, not the ones of the render that started it.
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
        body: {
          line: `${b} ${n} ${t}`.trim().slice(0, 512),
          brand: b,
          name: n,
          type: t || null,
          barcode: code || null,
        },
      });
      if (id !== run.current || latest.current.manual) return;
      setSuggestion(s);
      latest.current.onChoice(choiceFor(s.card, s.candidates[0]?.confidence));
    } catch (e) {
      if (id !== run.current) return;
      setSuggestion({ enabled: true, candidates: [], card: null, error: errorText(e) });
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
      // What the shop already has: the same product, or similar names (an error only hides it).
      api<CardDraft>("/admin/cards/draft", {
        body: { line: `${b} ${n} ${t}`.trim().slice(0, 512), barcode: code || null },
      })
        .then((d) => {
          if (check === checks.current) setDraft({ key, draft: d });
        })
        .catch(() => {
          if (check === checks.current) setDraft(null);
        });
      const now = latest.current;
      if (now.enabled && !now.manual && !now.nameIsSuggestion && now.searched !== key)
        void search(key, b, n, t, code);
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
  const similar = shown
    ? shown.similar.filter((s) => s.product_id !== shown.product?.product_id)
    : [];

  return (
    <View style={{ gap: 10 }}>
      {shown?.product && (
        <Notice tone="warn">
          Такой товар уже есть: {shown.product.label}
          {shown.product.volumes.length > 0 ? ` (${shown.product.volumes.join(", ")})` : ""}. Новый
          объём добавьте в его карточке: второй такой же товар не нужен.{" "}
          <Txt
            style={{ textDecorationLine: "underline" }}
            onPress={() => router.push(`/admin/products/${shown.product?.product_id}`)}
          >
            Открыть
          </Txt>
        </Notice>
      )}
      {shown?.barcode_owner && (
        <Notice tone="warn">
          Штрихкод {shown.barcode} уже у товара {shown.barcode_owner}: второму товару его не
          добавить.
        </Notice>
      )}
      {similar.length > 0 && (
        <Notice tone="info">
          Похожие товары в магазине, проверьте, что это не он:{"\n"}
          {similar
            .map((s) => `• ${s.label}${s.volumes.length ? ` (${s.volumes.join(", ")})` : ""}`)
            .join("\n")}
        </Notice>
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
            <Button
              small
              kind="outline"
              title={`Найти по «${brand.trim()} ${name.trim()}»`}
              onPress={() => {
                setManual(false);
                void search(
                  key,
                  brand.trim(),
                  name.trim(),
                  type.trim(),
                  barcode.replace(/\s/g, ""),
                );
              }}
            />
          )}
          {brandNote && <Notice tone="warn">{brandNote}</Notice>}
          {kept.length > 0 && (
            <View style={{ gap: 6 }}>
              <Muted style={{ fontSize: 13 }}>
                Не заменено, вы заполнили сами: {kept.map((k) => FILL_LABELS[k]).join(", ")}.
              </Muted>
              <Button small kind="outline" title="Заменить из подсказки" onPress={onReplace} />
            </View>
          )}
          {choice.card && choice.usePhoto && (
            <Txt style={{ fontSize: 12, fontFamily: fonts.sansMedium }}>
              Фото из подсказки сохранится при «Создать товар».
            </Txt>
          )}
        </>
      )}
    </View>
  );
}
