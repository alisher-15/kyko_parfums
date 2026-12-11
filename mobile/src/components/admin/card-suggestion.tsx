import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";
import { Pill, Toggle } from "@/components/admin/kit";
import { Button, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { CardSuggestion, FragranceCandidate, SuggestedCard } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { openPage } from "@/lib/browser";
import { colors, fonts, radius } from "@/theme";

export const CONFIDENCE: Record<
  FragranceCandidate["confidence"],
  { label: string; tone: "ok" | "warn" | "muted" }
> = {
  high: { label: "Скорее всего он", tone: "ok" },
  medium: { label: "Похоже, проверьте", tone: "warn" },
  low: { label: "Не уверен, проверьте", tone: "muted" },
};

/** The suggestion's part of a new card: what «Создать» sends with the photo and the facts. */
export interface SuggestionChoice {
  card: SuggestedCard | null;
  usePhoto: boolean;
  useFacts: boolean;
  description: string;
  topNotes: string;
  midNotes: string;
  baseNotes: string;
  group: string;
}

export function choiceFor(
  card: SuggestedCard | null,
  confidence?: FragranceCandidate["confidence"],
): SuggestionChoice {
  // A low guess is shown but not taken unless the owner switches it on.
  const sure = !!card && (card.barcode_match || confidence !== "low");
  return {
    card,
    usePhoto: sure && !!card?.image_url,
    useFacts: sure && card?.source === "parfumo",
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

/** The pill of how sure a suggestion is. */
export function sureness(suggestion: CardSuggestion | null, card: SuggestedCard | null) {
  if (!card) return null;
  if (card.barcode_match) return { label: "Совпал штрихкод", tone: "ok" as const };
  const top = suggestion?.candidates[0];
  if (top && top.url === card.url) return CONFIDENCE[top.confidence];
  return { label: "Выбран вами", tone: "warn" as const };
}

/**
 * «Фото и описание» of a card made from a price list line (the site's CardSuggestionPanel): the
 * fragrance the line most likely is, its photo, notes and description in the shop's words.
 * Another suggestion or a pasted Parfumo / Fragrantica link replaces it.
 */
export function CardSuggestionPanel({
  suggestion,
  loading,
  choice,
  onChoice,
  barcode,
}: {
  suggestion: CardSuggestion | null;
  loading: boolean;
  choice: SuggestionChoice;
  onChoice: (c: SuggestionChoice) => void;
  barcode: string | null;
}) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (suggestion && !suggestion.enabled) return null;

  const pick = async (url: string, confidence?: FragranceCandidate["confidence"]) => {
    setBusy(true);
    setError(null);
    try {
      const card = await api<SuggestedCard>("/admin/cards/suggest/source", {
        body: { url, barcode },
      });
      onChoice(choiceFor(card, confidence ?? "medium"));
      setLink("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const card = choice.card;
  const sure = sureness(suggestion, card);
  const set = (patch: Partial<SuggestionChoice>) => onChoice({ ...choice, ...patch });

  return (
    <View
      style={{
        gap: 10,
        borderWidth: 1,
        borderColor: colors.line,
        borderRadius: radius.md,
        padding: 10,
        backgroundColor: colors.white,
      }}
    >
      <Txt style={{ fontFamily: fonts.sansSemi }}>Фото и описание из базы ароматов</Txt>
      {loading && (
        <View style={{ gap: 4 }}>
          <Loader />
          <Muted style={{ fontSize: 12 }}>
            Ищу аромат на Parfumo… Первый поиск может занять до минуты
          </Muted>
        </View>
      )}
      {suggestion?.error && <Notice tone="warn">{suggestion.error}</Notice>}
      {!loading && suggestion && !card && !suggestion.candidates.length && (
        <Muted style={{ fontSize: 13 }}>
          Такой аромат не нашёлся. Вставьте ссылку на него с Parfumo или Fragrantica.
        </Muted>
      )}
      {card && (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {card.image_url && (
            <Image
              source={{ uri: card.image_url }}
              contentFit="contain"
              accessibilityLabel={`${card.brand} ${card.name}`}
              style={{
                width: 88,
                height: 88,
                borderRadius: radius.sm,
                borderWidth: 1,
                borderColor: colors.line,
                backgroundColor: colors.white,
              }}
            />
          )}
          <View style={{ flex: 1, gap: 4 }}>
            <Txt
              style={{ fontFamily: fonts.sansSemi, textDecorationLine: "underline" }}
              onPress={() => void openPage(card.url)}
            >
              {card.brand} {card.name}
            </Txt>
            <Muted style={{ fontSize: 12 }}>
              {[card.type, card.year, card.source === "fragrantica" ? "Fragrantica" : "Parfumo"]
                .filter(Boolean)
                .join(" · ")}
            </Muted>
            {sure && <Pill label={sure.label} tone={sure.tone} />}
            {card.accords.length > 0 && (
              <Muted style={{ fontSize: 12 }}>{card.accords.join(", ")}</Muted>
            )}
          </View>
        </View>
      )}
      {card?.image_url && (
        <Toggle label="Взять фото" value={choice.usePhoto} onChange={(v) => set({ usePhoto: v })} />
      )}
      {card?.source === "parfumo" && (
        <Toggle
          label="Взять ноты и описание"
          value={choice.useFacts}
          onChange={(v) => set({ useFacts: v })}
        />
      )}
      {card && choice.useFacts && !card.top_notes && !card.mid_notes && !card.base_notes && (
        <Muted style={{ fontSize: 12 }}>
          На странице аромата нет пирамиды нот: впишите ноты сами или оставьте поля пустыми.
        </Muted>
      )}
      {card && choice.useFacts && (
        <>
          <Field
            label="Верхние ноты"
            value={choice.topNotes}
            onChangeText={(t) => set({ topNotes: t })}
          />
          <Field
            label="Ноты сердца"
            value={choice.midNotes}
            onChangeText={(t) => set({ midNotes: t })}
          />
          <Field
            label="Базовые ноты"
            value={choice.baseNotes}
            onChangeText={(t) => set({ baseNotes: t })}
          />
          <Field
            label="Группа ароматов"
            value={choice.group}
            onChangeText={(t) => set({ group: t })}
          />
          <Field
            label="Описание (наш текст, можно поправить)"
            value={choice.description}
            onChangeText={(t) => set({ description: t })}
            multiline
          />
        </>
      )}
      {suggestion && suggestion.candidates.length > 1 && (
        <View style={{ gap: 6 }}>
          <Muted style={{ fontSize: 12 }}>Другие варианты:</Muted>
          {suggestion.candidates
            .filter((c) => c.url !== card?.url)
            .map((c) => (
              <Button
                key={c.url}
                small
                kind="outline"
                title={`${c.brand} ${c.name}`}
                disabled={busy}
                onPress={() => void pick(c.url, c.confidence)}
              />
            ))}
        </View>
      )}
      <Field
        label="Ссылка на аромат"
        placeholder="parfumo.com или fragrantica.com"
        value={link}
        onChangeText={setLink}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <Button
        small
        kind="outline"
        title="Взять по ссылке"
        disabled={busy || !link.trim()}
        onPress={() => void pick(link.trim())}
      />
      {busy && <Loader />}
      {error && <Notice tone="error">{error}</Notice>}
      <Muted style={{ fontSize: 12 }}>
        Фото и описание проверьте сами: подсказка может ошибиться. Ноты и описание сайт пишет своими
        словами, текст с чужих сайтов не копируется.
      </Muted>
    </View>
  );
}
