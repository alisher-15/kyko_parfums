import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import {
  CardSuggestionPanel,
  choiceBody,
  choiceFor,
  type SuggestionChoice,
} from "@/components/admin/card-suggestion";
import { ChipPicker, Toggle, parseMoney } from "@/components/admin/kit";
import { SectionPicker } from "@/components/admin/section-picker";
import { Button, ErrorState, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import type {
  AdminCategory,
  CardDraft,
  CardSuggestion,
  NewCardResult,
  SimilarProduct,
} from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { GENDER_LABELS } from "@/lib/format";
import type { Gender } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

/**
 * A card made right under a price list line (or an unknown barcode) that no product matches: the
 * line is read into a brand, a name, a type and a volume, the app says what it already has that
 * looks alike, and one button makes the product and links the line (the site's NewCardForm).
 */
export function NewCardForm({
  line,
  barcode,
  supplierId,
  onCreated,
  onCancel,
  onLink,
  suggestion,
  fromScan = false,
}: {
  line: string;
  barcode: string | null;
  supplierId: number | null;
  onCreated: (made: NewCardResult) => Promise<void> | void;
  onCancel: () => void;
  onLink?: (variantId: number, label?: string) => Promise<void> | void;
  /** Already asked for by «Подобрать для всех»: not asked again. */
  suggestion?: CardSuggestion | null;
  /** Opened for a scanned code no volume carries («Скан»), not for a price list line. */
  fromScan?: boolean;
}) {
  const draft = useQuery({
    queryKey: ["/admin/cards/draft", line, barcode],
    queryFn: () => api<CardDraft>("/admin/cards/draft", { body: { line, barcode } }),
    staleTime: 0,
  });
  if (draft.error) return <ErrorState message={errorText(draft.error)} onRetry={draft.refetch} />;
  if (!draft.data) return <Loader />;
  return (
    <Form
      draft={draft.data}
      line={line}
      supplierId={supplierId}
      onCreated={onCreated}
      onCancel={onCancel}
      onLink={onLink}
      preloaded={suggestion ?? null}
      fromScan={fromScan}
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
  fromScan,
}: {
  preloaded: CardSuggestion | null;
  fromScan: boolean;
  draft: CardDraft;
  line: string;
  supplierId: number | null;
  onCreated: (made: NewCardResult) => Promise<void> | void;
  onCancel: () => void;
  onLink?: (variantId: number, label?: string) => Promise<void> | void;
}) {
  const tree = useQuery({
    queryKey: ["/admin/categories"],
    queryFn: () => api<AdminCategory[]>("/admin/categories"),
  });
  const [brand, setBrand] = useState(draft.brand);
  const [name, setName] = useState(draft.name);
  const [type, setType] = useState(draft.type ?? "");
  const [gender, setGender] = useState<Gender | null>(draft.gender);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [volume, setVolume] = useState(draft.volume_ml ? String(draft.volume_ml) : "");
  const [tester, setTester] = useState(draft.tester);
  const [code, setCode] = useState(draft.barcode ?? "");
  const [price, setPrice] = useState("");
  const [wholesale, setWholesale] = useState("");
  const [bulk, setBulk] = useState("");
  const [volumeError, setVolumeError] = useState<string | null>(null);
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
    if (!nameTouched && (card.source === "parfumo" || card.facts_url)) setName(card.name);
    if (card.gender) setGender((g) => g ?? card.gender);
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
        if (!cancelled)
          setSuggestion({ enabled: true, candidates: [], card: null, error: errorText(e) });
      });
    return () => {
      cancelled = true;
    };
    // Asked once, when the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // No section chosen: the first perfume section. Perfume needs a volume (the server's check).
  const kind = categoryId
    ? (tree.data?.find((c) => c.id === categoryId)?.kind ?? "perfume")
    : "perfume";
  const needsVolume = kind === "perfume";

  const submit = async () => {
    setError(null);
    setVolumeError(null);
    if (needsVolume && !volume) {
      setVolumeError("Укажите объём, мл: у парфюмерии он обязателен");
      return;
    }
    setBusy(true);
    try {
      const made = await api<NewCardResult>("/admin/cards", {
        body: {
          supplier_id: supplierId,
          line: supplierId ? line : null,
          brand: brand.trim(),
          name: name.trim(),
          type: type.trim() || null,
          gender,
          category_id: categoryId,
          volume_ml: volume ? Number(volume) : null,
          tester,
          barcode: code.trim() || null,
          retail_price: parseMoney(price),
          wholesale_price: price.trim() ? parseMoney(wholesale) : null,
          bulk_price: price.trim() ? parseMoney(bulk) : null,
          ...choiceBody(choice),
        },
      });
      await onCreated(made);
    } catch (e) {
      const text = errorText(e);
      // The server's own check of the volume goes under the volume field.
      if (/объ[её]м/i.test(text)) setVolumeError(text);
      else setError(text);
      setBusy(false);
    }
  };

  const linkTo = async (variantId: number, label?: string) => {
    if (!onLink) return;
    setBusy(true);
    setError(null);
    try {
      await onLink(variantId, label);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const linkExisting = async () => {
    if (!onLink || draft.variant_id == null) return;
    setBusy(true);
    setError(null);
    try {
      await onLink(draft.variant_id, draft.variant_label ?? undefined);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <View
      style={{
        gap: 10,
        borderWidth: 1,
        borderColor: colors.line,
        borderRadius: radius.md,
        padding: 12,
      }}
    >
      <Txt style={{ fontFamily: fonts.sansSemi }}>
        {fromScan ? "Новая карточка со штрихкодом" : "Новая карточка из строки прайса"}
      </Txt>
      {draft.variant_id != null && (
        <Notice tone="warn">
          Такой товар уже есть: {draft.variant_label}. Второй создавать не нужно.
        </Notice>
      )}
      {draft.variant_id != null && onLink && (
        <Button
          small
          title="Привязать к нему"
          disabled={busy}
          onPress={() => void linkExisting()}
        />
      )}
      {draft.barcode_owner && (
        <Notice tone="warn">
          Штрихкод {draft.barcode} уже у товара {draft.barcode_owner}: карточка с ним не создастся.
        </Notice>
      )}
      {draft.product && draft.variant_id == null && (
        <Muted style={{ fontSize: 13 }}>
          Товар «{draft.product.label}» уже есть
          {draft.product.volumes.length > 0 ? ` (${draft.product.volumes.join(", ")})` : ""}: к нему
          добавится новый объём.{" "}
          <Txt
            style={{ fontSize: 13, textDecorationLine: "underline" }}
            onPress={() => router.push(`/admin/products/${draft.product?.product_id}`)}
          >
            Открыть
          </Txt>
        </Muted>
      )}
      {draft.product && draft.variant_id == null && onLink && (
        <LinkVolumes product={draft.product} busy={busy} onLink={linkTo} />
      )}
      {!draft.product && draft.similar.length > 0 && (
        <Notice tone="warn">
          Похожие товары на сайте, проверьте, что это не он:{"\n"}
          {draft.similar
            .filter((s) => !onLink || !s.variants?.length)
            .map((s) => `• ${s.label}${s.volumes.length ? ` (${s.volumes.join(", ")})` : ""}`)
            .join("\n")}
          {"\n"}
          {fromScan
            ? "Если это он, добавьте штрихкод в его карточке в «Товарах»."
            : onLink
              ? "Если это он — привяжите строку к нужному объёму."
              : "Если это он, закройте форму и нажмите «Привязать»."}
        </Notice>
      )}
      {!draft.product &&
        onLink &&
        draft.similar
          .filter((s) => s.variants?.length)
          .map((s) => (
            <View key={s.product_id} style={{ gap: 4 }}>
              <Txt
                style={{ fontSize: 13, fontFamily: fonts.sansMedium }}
                onPress={() => router.push(`/admin/products/${s.product_id}`)}
              >
                {s.label}
              </Txt>
              <LinkVolumes product={s} busy={busy} onLink={linkTo} />
            </View>
          ))}
      {wanted && (
        <CardSuggestionPanel
          suggestion={suggestion}
          loading={!suggestion}
          choice={choice}
          onChoice={take}
          barcode={draft.barcode}
        />
      )}
      <Field
        label="Бренд"
        value={brand}
        onChangeText={setBrand}
        hint={draft.brand_id == null ? "Такого бренда нет: он создастся" : undefined}
      />
      <Field
        label="Название"
        value={name}
        onChangeText={(t) => {
          setName(t);
          setNameTouched(true);
        }}
        hint={
          name !== draft.name
            ? `${fromScan ? "Из описания" : "Из прайса"}: ${draft.name}`
            : undefined
        }
      />
      <SectionPicker
        all={tree.data ?? []}
        value={categoryId}
        onChange={setCategoryId}
        none="По умолчанию"
      />
      <ChipPicker
        label="Тип"
        value={type || null}
        options={TYPES.map((t) => ({ value: t, label: t }))}
        onChange={(v) => setType(v ?? "")}
        allowNone="Без типа"
      />
      <ChipPicker
        label="Пол"
        value={gender}
        options={(Object.keys(GENDER_LABELS) as Gender[]).map((g) => ({
          value: g,
          label: GENDER_LABELS[g],
        }))}
        onChange={setGender}
        allowNone="Не указан"
      />
      <Field
        label="Объём, мл"
        value={volume}
        onChangeText={(t) => {
          setVolume(t.replace(/\D/g, ""));
          setVolumeError(null);
        }}
        keyboardType="number-pad"
        invalid={!!volumeError}
        hint={volumeError ?? (needsVolume ? "Обязателен для парфюмерии" : undefined)}
      />
      <Field label="Штрихкод" value={code} onChangeText={setCode} keyboardType="number-pad" />
      <Field
        label="Цена на сайте, ₸"
        value={price}
        onChangeText={setPrice}
        keyboardType="number-pad"
        hint="Пусто: карточка скрыта, цену поставите потом"
      />
      <Field
        label="Оптовая цена, ₸"
        value={wholesale}
        onChangeText={setWholesale}
        keyboardType="number-pad"
        editable={!!price.trim()}
        hint="Необязательно, только вместе с розничной"
      />
      <Field
        label="Крупный опт, ₸"
        value={bulk}
        onChangeText={setBulk}
        keyboardType="number-pad"
        editable={!!price.trim()}
        hint="Необязательно"
      />
      <Toggle label="Тестер" value={tester} onChange={setTester} />
      <Muted style={{ fontSize: 12 }}>
        {fromScan
          ? "Себестоимость придёт с прайсом поставщика или приёмкой. Остаток 0: товар появится после приёмки."
          : "Себестоимость возьмётся из этого прайса, когда вы его примените, и приложение запомнит наценки введённых цен. Остаток 0: товар появится после приёмки."}
      </Muted>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          small
          title={fromScan ? "Создать" : "Создать и привязать"}
          disabled={busy || !brand.trim() || !name.trim()}
          onPress={() => void submit()}
        />
        <Button small kind="outline" title="Отмена" disabled={busy} onPress={onCancel} />
      </View>
    </View>
  );
}

/** «Привязать к нему»: the line linked to one of a product's volumes. */
function LinkVolumes({
  product,
  busy,
  onLink,
}: {
  product: SimilarProduct;
  busy: boolean;
  onLink: (variantId: number, label?: string) => void;
}) {
  const variants = product.variants ?? [];
  if (!variants.length) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      <Muted style={{ fontSize: 12 }}>Привязать к нему:</Muted>
      {variants.map((v) => (
        <Button
          key={v.variant_id}
          small
          kind="outline"
          title={v.label}
          accessibilityLabel={`Привязать к ${product.label}, ${v.label}`}
          disabled={busy}
          onPress={() => void onLink(v.variant_id, `${product.label}, ${v.label}`)}
        />
      ))}
    </View>
  );
}
