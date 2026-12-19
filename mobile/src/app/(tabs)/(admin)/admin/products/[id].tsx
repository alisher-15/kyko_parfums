import Ionicons from "@expo/vector-icons/Ionicons";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { choiceFor, hasFacts, type SuggestionChoice } from "@/components/admin/card-suggestion";
import { ImageUpload } from "@/components/admin/image-upload";
import { NewProductSuggestion } from "@/components/admin/new-product-suggestion";
import {
  AdminScreen,
  Block,
  ChipPicker,
  Toggle,
  confirm,
  parseMoney,
} from "@/components/admin/kit";
import { ProductSuggestion } from "@/components/admin/product-suggestion";
import { SectionPicker } from "@/components/admin/section-picker";
import { VariantsEditor, type RegisterSave } from "@/components/admin/variants";
import { Button, ErrorState, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import type {
  AdminCategory,
  AdminProduct,
  FieldValues,
  NameCount,
  PriceChange,
  PriceField,
  StockMovement,
} from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { GENDER_LABELS, STOCK_REASON_LABELS, dateTime, tenge, volumeLabel } from "@/lib/format";
import { firstVolumeProblem, likeFields } from "@/lib/product-admin";
import { useApi } from "@/lib/queries";
import {
  brandFor,
  fillFields,
  nextChoice,
  offeredFields,
  replaceKept,
  takesFields,
  type FillKey,
  type FillResult,
  type Fields,
  type Filled,
} from "@/lib/suggestion-fill";
import type { Brand, Gender } from "@/lib/types";
import { colors, fonts } from "@/theme";

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

export default function ProductAdminScreen() {
  const { id, like, name } = useLocalSearchParams<{
    id: string;
    like?: string;
    name?: string;
  }>();
  const isNew = id === "new";
  return (
    <AdminScreen title={isNew ? (like ? "Похожий товар" : "Новый товар") : "Товар"} area={null}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        {isNew ? (
          <NewProduct
            like={like && /^\d+$/.test(like) ? Number(like) : null}
            badLike={like && !/^\d+$/.test(like) ? like : null}
            name={name?.trim().slice(0, 255) || undefined}
          />
        ) : (
          <EditProduct id={Number(id)} />
        )}
      </KeyboardAvoidingView>
    </AdminScreen>
  );
}

/** Lists, the product itself and its histories are reloaded after any change. */
function useRefreshProducts() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/admin/products"),
    });
}

/**
 * «Сохранить всё (N)»: the product's form and each edited volume put their save here; one
 * button saves them all, one after another. While anything is unsaved, leaving the screen asks.
 */
function useSaveAll() {
  const savers = useRef(new Map<string, () => Promise<void>>());
  const [count, setCount] = useState(0);
  const register: RegisterSave = useCallback((key, save) => {
    if (save) savers.current.set(key, save);
    else savers.current.delete(key);
    setCount(savers.current.size);
  }, []);
  const saveAll = async () => {
    // The form first: a volume's save reloads the product. Every edit is tried, as on the site:
    // the failures are said together and stay edited.
    const all = [...savers.current.entries()].sort(([a], [b]) =>
      a === "form" ? -1 : b === "form" ? 1 : 0,
    );
    const failed: string[] = [];
    for (const [, save] of all) {
      try {
        await save();
      } catch (e) {
        failed.push(errorText(e));
      }
    }
    if (failed.length) throw new Error(`Не сохранено — ${failed.join("; ")}`);
  };
  return { count, register, saveAll };
}

/** Asks before leaving the screen with unsaved edits (back, swipe, another tab's link). */
function useLeaveGuard(dirty: boolean) {
  const [leaving, setLeaving] = useState(false);
  usePreventRemove(dirty && !leaving, ({ repeat }) => {
    void confirm(
      "Уйти без сохранения?",
      "Изменения в карточке не сохранены и пропадут.",
      "Уйти",
    ).then((ok) => {
      if (!ok) return;
      setLeaving(true);
      repeat();
    });
  });
}

/** `name`: the form starts with it («Завести товар» from «Искали, но не нашли»). */
function NewProduct({
  like,
  badLike,
  name,
}: {
  like: number | null;
  badLike: string | null;
  name?: string;
}) {
  const refresh = useRefreshProducts();
  // «Создать похожий»: the form starts with that product's brand, section and description.
  const source = useApi<AdminProduct>(like ? `/admin/products/${like}` : null);
  const [dirty, setDirty] = useState(false);
  const [created, setCreated] = useState<number | null>(null);
  useLeaveGuard(dirty && created === null);
  // Opened once the guard is off (its layout effect runs before this one).
  useEffect(() => {
    if (created !== null) router.replace(`/admin/products/${created}`);
  }, [created]);
  if (like && source.error && !source.data)
    return <ErrorState message={source.error.message} onRetry={() => void source.refetch()} />;
  if (like && !source.data) return <Loader />;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 16 }}
      keyboardShouldPersistTaps="handled"
    >
      {badLike && (
        <Notice tone="error">{`Нет товара «${badLike}» для «Создать похожий»: форма пустая`}</Notice>
      )}
      {source.data && (
        <Notice tone="info">
          Похожий на «{source.data.brand.name} {source.data.name}»: бренд, раздел и описание уже
          заполнены, впишите название.
        </Notice>
      )}
      <ProductForm
        initial={
          source.data || name
            ? { ...(source.data ? likeFields(source.data) : {}), ...(name ? { name } : {}) }
            : undefined
        }
        onDirtyChange={setDirty}
        onSaved={(p) => {
          void refresh();
          setCreated(p.id);
        }}
      />
    </ScrollView>
  );
}

function EditProduct({ id }: { id: number }) {
  const refresh = useRefreshProducts();
  const product = useApi<AdminProduct>(`/admin/products/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [showing, setShowing] = useState(false);
  const [showError, setShowError] = useState<string | null>(null);
  const edits = useSaveAll();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [formVersion, setFormVersion] = useState(0);
  const [formDirty, setFormDirty] = useState(false);
  useLeaveGuard(edits.count > 0);

  if (product.error && !product.data)
    return <ErrorState message={product.error.message} onRetry={() => void product.refetch()} />;
  if (!product.data) return <Loader />;
  const p = product.data;

  const remove = async () => {
    if (
      !(await confirm(
        "Удалить товар?",
        `${p.brand.name} ${p.name} со всеми объёмами, насовсем. Удалить можно только товар без ` +
          "остатков и без истории (продаж, приёмок, пересчётов, движений склада).",
        "Удалить",
      ))
    )
      return;
    setError(null);
    try {
      await api(`/admin/products/${id}`, { method: "DELETE" });
      edits.register("form", null);
      void refresh();
      router.back();
    } catch (e) {
      setError(errorText(e));
    }
  };

  // A new product starts hidden: say so on its screen until it is shown (the site's page too).
  const show = async () => {
    setShowError(null);
    setShowing(true);
    try {
      await api(`/admin/products/${id}`, { method: "PATCH", body: { is_active: true } });
      await refresh();
    } catch (e) {
      setShowError(errorText(e));
    } finally {
      setShowing(false);
    }
  };
  const priced = p.variants.some((v) => v.is_active && Number(v.retail_price) > 0);

  const saveAll = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await edits.saveAll();
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {p.is_active && (
            <Button
              small
              kind="outline"
              icon="open-outline"
              title="На витрине"
              onPress={() => router.push(`/product/${id}`)}
            />
          )}
          <Button
            small
            kind="outline"
            icon="copy-outline"
            title="Создать похожий"
            onPress={() =>
              router.push({
                pathname: "/admin/products/[id]",
                params: { id: "new", like: String(id) },
              })
            }
          />
        </View>
        {!p.is_active && (
          <View style={{ gap: 8 }} testID="product-hidden">
            <Notice tone="warn">
              {"Товар скрыт с сайта — покупатели его не видят. " +
                (priced
                  ? "Когда карточка готова, покажите его."
                  : "Сначала задайте цену хотя бы одному объёму и включите у него «Показывать на сайте».")}
            </Notice>
            <Button
              small
              icon="eye-outline"
              title="Показать на сайте"
              loading={showing}
              disabled={showing}
              onPress={() => void show()}
            />
            {showError && <Notice tone="error">{showError}</Notice>}
          </View>
        )}
        {p.is_active && p.not_sold_reason && (
          <Notice tone="warn">Не продаётся на сайте: {p.not_sold_reason}.</Notice>
        )}
        <ProductForm
          // Keyed by the product only: a key on updated_at rebuilt the volumes inside the form
          // after every save or «Показать на сайте» and dropped their unsaved prices.
          key={p.id}
          resetKey={formVersion}
          product={p}
          register={edits.register}
          onDirtyChange={setFormDirty}
          onSaved={() => void refresh()}
          middle={
            <VariantsEditor
              productId={id}
              kind={p.kind}
              variants={p.variants}
              register={edits.register}
              onChanged={() => void refresh()}
            />
          }
          suggestion={
            <ProductSuggestion
              product={p}
              beforeApply={async () =>
                !formDirty ||
                (await confirm(
                  "Записать из базы ароматов?",
                  "Несохранённые правки карточки (не объёмов) пропадут.",
                  "Записать",
                ))
              }
              onApplied={async () => {
                // The form takes the written fields once the product is read again.
                await refresh();
                setFormVersion((n) => n + 1);
              }}
            />
          }
        />
        <StockHistory productId={id} />
        <PriceHistory productId={id} />
        {error && <Notice tone="error">{error}</Notice>}
        <Button
          kind="danger"
          icon="trash-outline"
          title="Удалить товар"
          onPress={() => void remove()}
        />
        <Muted style={{ fontSize: 12, textAlign: "center" }}>
          Товар с историей (продажи, приёмки, остатки) удалить нельзя — его скрывают переключателем
          «Показывать на сайте».
        </Muted>
      </ScrollView>
      {edits.count > 0 && (
        <View
          style={{
            padding: 12,
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: colors.line,
            backgroundColor: colors.white,
          }}
        >
          {saveError && <Notice tone="error">{saveError}</Notice>}
          <Button
            icon="save-outline"
            title={`Сохранить всё (${edits.count})`}
            testID="product-save-all"
            loading={saving}
            onPress={() => void saveAll()}
          />
        </View>
      )}
    </View>
  );
}

type FormState = {
  brand_id: number | null;
  category_id: number | null;
  name: string;
  type: string;
  category: string;
  gender: Gender | null;
  longevity: string;
  top_notes: string;
  mid_notes: string;
  base_notes: string;
  description: string;
  search_names: string;
  image_url: string | null;
  is_active: boolean;
  is_new: boolean;
};

function toForm(p?: AdminProduct): FormState {
  return {
    brand_id: p?.brand_id ?? null,
    category_id: p?.category_id ?? null,
    name: p?.name ?? "",
    type: p?.type ?? "",
    category: p?.category ?? "",
    gender: p?.gender ?? null,
    longevity: p?.longevity ?? "",
    top_notes: p?.top_notes ?? "",
    mid_notes: p?.mid_notes ?? "",
    base_notes: p?.base_notes ?? "",
    description: p?.description ?? "",
    search_names: p?.search_names ?? "",
    image_url: p?.image_url ?? null,
    // A new product starts hidden: until a volume has a price it would read «Цена по запросу».
    is_active: p?.is_active ?? false,
    is_new: p?.is_new ?? false,
  };
}

/** The first volume of a new product, saved with it in one step. */
type FirstVolume = {
  volume_ml: string;
  option: string;
  is_tester: boolean;
  retail_price: string;
  wholesale_price: string;
  bulk_price: string;
  barcode: string;
};

const NO_VOLUME: FirstVolume = {
  volume_ml: "",
  option: "",
  is_tester: false,
  retail_price: "",
  wholesale_price: "",
  bulk_price: "",
  barcode: "",
};

/**
 * The product's own fields. In the card: the photo, brand and name first, then `middle` (the
 * volumes), then the section, the toggles and «Описание и ноты» (folded). A new product also
 * gets «Первый объём»: with a retail price it is created with the product.
 */
function ProductForm({
  product,
  initial,
  onSaved,
  onDirtyChange,
  register,
  middle,
  suggestion,
  resetKey,
}: {
  product?: AdminProduct;
  /** A change takes the fields from `product` again (after «Фото и описание из базы ароматов»). */
  resetKey?: number;
  /** A new product's fields filled in beforehand («Создать похожий»). */
  initial?: Partial<FormState>;
  onSaved: (p: AdminProduct) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** «Сохранить всё (N)» of the card: the edited form puts its save there. */
  register?: RegisterSave;
  middle?: ReactNode;
  /** «Фото и описание из базы ароматов», shown in «Описание и ноты». */
  suggestion?: ReactNode;
}) {
  const brands = useApi<Brand[]>("/admin/brands");
  const tree = useApi<AdminCategory[]>("/admin/categories");
  // The groups and longevities other products have: one spelling instead of three.
  const values = useApi<FieldValues>("/admin/products/field-values");
  const queryClient = useQueryClient();
  const [start] = useState<FormState>(() => ({
    ...toForm(product),
    ...(product ? {} : initial),
  }));
  const [form, setForm] = useState<FormState>(start);
  // What the server keeps (after a save): the form is edited when it differs.
  const [kept, setKept] = useState<FormState>(start);
  const [first, setFirst] = useState<FirstVolume>(NO_VOLUME);
  const [notesOpen, setNotesOpen] = useState(!product);
  // Fields written elsewhere, taken while rendering (React's «adjust state on a prop change»):
  // a suggestion applied (resetKey) takes the product as read again; «Показать на сайте» above
  // the form takes the new visibility unless the switch here was edited.
  const [seenReset, setSeenReset] = useState(resetKey);
  const [seenActive, setSeenActive] = useState(product?.is_active);
  if (product && seenReset !== resetKey) {
    setSeenReset(resetKey);
    setSeenActive(product.is_active);
    setForm(toForm(product));
    setKept(toForm(product));
  } else if (product && seenActive !== product.is_active) {
    setSeenActive(product.is_active);
    setKept({ ...kept, is_active: product.is_active });
    if (form.is_active === kept.is_active) setForm({ ...form, is_active: product.is_active });
  }
  // A new product starts in the first perfume section, as the shop is mostly perfumes.
  const defaultSection = tree.data?.find((c) => c.parent_id === null && c.kind === "perfume");
  const categoryId = form.category_id ?? (!product && defaultSection ? defaultSection.id : null);
  // Perfume fields (concentration, olfactory group, longevity, notes) only for perfumes.
  const kind = tree.data?.find((c) => c.id === categoryId)?.kind ?? "perfume";
  const perfume = kind === "perfume";
  const fields = {
    volume: kind !== "accessories",
    option: kind !== "perfume",
    tester: kind !== "accessories",
  };
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof FormState) => (text: string) => setForm({ ...form, [key]: text });
  // A new product's «Фото и описание из базы ароматов»: the chosen fragrance, what it wrote into
  // the form (replaced only while nobody changed it), and what the owner's own text kept.
  const [choice, setChoice] = useState<SuggestionChoice>(() => choiceFor(null));
  const [filled, setFilled] = useState<Filled>({});
  const [ownFields, setOwnFields] = useState<FillKey[]>([]);
  const [brandFilled, setBrandFilled] = useState<number | null>(null);
  const [brandNote, setBrandNote] = useState<string | null>(null);
  // A photo already taken into the shop: a second «Создать» after an error doesn't take it again.
  const tookPhoto = useRef<{ src: string; url: string } | null>(null);
  const fillable = (f: FormState): Fields => ({
    name: f.name,
    type: f.type,
    gender: f.gender ?? "",
    category: f.category,
    top_notes: f.top_notes,
    mid_notes: f.mid_notes,
    base_notes: f.base_notes,
    description: f.description,
  });
  const withFill = (f: FormState, r: FillResult): FormState => ({
    ...f,
    ...r.form,
    gender: (r.form.gender || null) as Gender | null,
  });
  const take = (picked: SuggestionChoice) => {
    const c = nextChoice(choice, picked, !!form.image_url, hasFacts(choice.card));
    const r = fillFields(fillable(form), filled, offeredFields(c, perfume));
    let next = withFill(form, r);
    let note: string | null = null;
    if (
      c.card?.brand &&
      takesFields(c) &&
      (form.brand_id == null || form.brand_id === brandFilled)
    ) {
      const b = brandFor(brands.data ?? [], c.card.brand);
      if (b) {
        next = { ...next, brand_id: b.id };
        setBrandFilled(b.id);
      } else {
        note = `Бренда «${c.card.brand}» нет в списке: выберите его или создайте.`;
        // A brand an earlier link picked is not this fragrance's.
        if (form.brand_id != null && form.brand_id === brandFilled) {
          next = { ...next, brand_id: null };
          setBrandFilled(null);
        }
      }
    }
    setForm(next);
    setFilled(r.filled);
    setOwnFields(r.kept);
    setBrandNote(note);
    setChoice(c);
  };
  const replaceOwn = () => {
    const r = replaceKept(fillable(form), filled, offeredFields(choice, perfume), ownFields);
    setForm(withFill(form, r));
    setFilled(r.filled);
    setOwnFields([]);
  };
  // A suggestion's photo is taken at «Создать»: until then it counts as an unsaved edit too.
  const dirty =
    JSON.stringify(form) !== JSON.stringify(kept) ||
    (!product && JSON.stringify(first) !== JSON.stringify(NO_VOLUME)) ||
    (!product && perfume && !!choice.card && choice.usePhoto);
  const firstPrice = parseMoney(first.retail_price) ?? 0;
  const firstProblem = product
    ? null
    : firstVolumeProblem(
        [
          first.volume_ml,
          first.option,
          first.retail_price,
          first.wholesale_price,
          first.bulk_price,
          first.barcode,
        ],
        parseMoney(first.retail_price),
        first.volume_ml,
        perfume,
      );
  const ready = !!form.brand_id && !!form.name.trim() && categoryId !== null;

  // «Показывать на сайте» is the owner's own switch: a price typed here never publishes it.
  const setFirstField = (key: keyof FirstVolume) => (text: string) =>
    setFirst({ ...first, [key]: text });

  /** Saves the form; throws when the server says no (the message is shown under the form). */
  const save = async () => {
    setMsg(null);
    if (firstProblem) {
      setMsg({ ok: false, text: firstProblem });
      throw new Error(firstProblem);
    }
    const nullIfEmpty = (s: string) => (s.trim() ? s.trim() : null);
    const body = {
      brand_id: form.brand_id,
      category_id: categoryId,
      name: form.name.trim(),
      type: nullIfEmpty(form.type),
      category: nullIfEmpty(form.category),
      gender: form.gender,
      longevity: nullIfEmpty(form.longevity),
      top_notes: nullIfEmpty(form.top_notes),
      mid_notes: nullIfEmpty(form.mid_notes),
      base_notes: nullIfEmpty(form.base_notes),
      description: nullIfEmpty(form.description),
      search_names: nullIfEmpty(form.search_names),
      image_url: form.image_url,
      is_active: form.is_active,
      is_new: form.is_new,
    };
    // The first volume goes with a new product when it has a retail price.
    const volume =
      !product && firstPrice > 0
        ? {
            volume_ml: fields.volume ? parseMoney(first.volume_ml) : null,
            option: fields.option ? first.option.trim() : "",
            is_tester: fields.tester && first.is_tester,
            retail_price: firstPrice,
            wholesale_price: parseMoney(first.wholesale_price),
            bulk_price: parseMoney(first.bulk_price),
            stock: 0,
            is_active: true,
          }
        : null;
    // The suggestion's photo goes into the shop's storage first; when it can't, the product is
    // made without it (keeping a photo the owner uploaded) and the owner is told.
    let photoNote = "";
    const photo =
      !product && perfume && choice.card && choice.usePhoto ? choice.card.image_url : null;
    if (photo) {
      try {
        if (tookPhoto.current?.src !== photo) {
          const url = (
            await api<{ url: string }>("/admin/cards/photo", { body: { image_url: photo } })
          ).url;
          tookPhoto.current = { src: photo, url };
        }
        body.image_url = tookPhoto.current.url;
      } catch (e) {
        photoNote = `Фото из базы ароматов не скачалось (${errorText(e)}): добавьте его в карточке.`;
      }
    }
    try {
      const saved = product
        ? await api<AdminProduct>(`/admin/products/${product.id}`, { method: "PATCH", body })
        : await api<AdminProduct>("/admin/products", {
            body: volume ? { ...body, variants: [volume] } : body,
          });
      // The barcode of the first volume goes on after the product is made.
      const code = first.barcode.replace(/\s/g, "");
      let note = "";
      if (volume && code) {
        const made = saved.variants.find(
          (v) =>
            !v.is_decant &&
            v.is_tester === volume.is_tester &&
            v.volume_ml === volume.volume_ml &&
            (v.option ?? "") === volume.option,
        );
        try {
          if (!made) throw new Error("объём не найден");
          await api(`/admin/variants/${made.id}/barcodes`, { body: { code } });
        } catch (e) {
          note = ` Штрихкод ${code} не добавлен: ${errorText(e)}`;
        }
      }
      setForm(toForm(saved));
      setKept(toForm(saved));
      setFirst(NO_VOLUME);
      setChoice(choiceFor(null));
      setFilled({});
      setOwnFields([]);
      if (photoNote) Alert.alert("Товар создан", photoNote);
      setMsg({ ok: !note, text: `Сохранено.${note}` });
      onSaved(saved);
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
      throw e;
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      await save();
    } catch {
      // shown under the form
    } finally {
      setBusy(false);
    }
  };

  // The card's «Сохранить всё» and the leave guard see the edited form.
  const latestSave = useRef(save);
  useEffect(() => {
    latestSave.current = save;
  });
  useEffect(() => {
    onDirtyChange?.(dirty);
    if (product) register?.("form", dirty ? () => latestSave.current() : null);
  }, [dirty, product, register, onDirtyChange]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- on unmount only
  useEffect(() => () => register?.("form", null), []);

  /** «+ Создать бренд «X»»: a brand of that name (an existing one is taken as it is). */
  const createBrand = async (name: string) => {
    const same = brands.data?.find((b) => b.name.trim().toLowerCase() === name.toLowerCase());
    if (same) {
      setForm((f) => ({ ...f, brand_id: same.id }));
      return;
    }
    const made = await api<Brand>("/admin/brands", { body: { name } });
    await queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && /^\/(admin\/)?brands/.test(q.queryKey[0]),
    });
    setForm((f) => ({ ...f, brand_id: made.id }));
  };

  return (
    <>
      <Block title={product ? `${product.brand.name} ${product.name}` : "Товар"}>
        <ImageUpload
          value={form.image_url}
          seed={product?.id ?? 0}
          onChange={(url) => {
            setForm((f) => ({ ...f, image_url: url }));
            // An uploaded photo is the product's: the suggestion's no longer takes its place.
            if (url) setChoice((c) => ({ ...c, usePhoto: false }));
          }}
          hint="Фото станет белым квадратом 600×600 с флаконом в масштабе магазина."
        />
        {brands.error && <Notice tone="error">{brands.error.message}</Notice>}
        {!brands.data && !brands.error && <Loader />}
        {brands.data && (
          <ChipPicker
            label="Бренд *"
            value={form.brand_id}
            options={brands.data.map((b) => ({ value: b.id, label: b.name }))}
            onChange={(v) => {
              setForm({ ...form, brand_id: v });
              setBrandNote(null);
            }}
            onCreate={createBrand}
            createLabel="Создать бренд"
          />
        )}
        <Field
          label="Название *"
          value={form.name}
          onChangeText={set("name")}
          testID="product-name"
        />
        {!product && (
          <NewProductSuggestion
            brand={brands.data?.find((b) => b.id === form.brand_id)?.name ?? ""}
            name={form.name}
            type={perfume && filled.type !== form.type ? form.type : ""}
            barcode={first.barcode}
            choice={choice}
            onChoice={take}
            kept={ownFields}
            onReplace={replaceOwn}
            hasPhoto={!!form.image_url}
            brandNote={brandNote}
            nameIsSuggestion={filled.name !== undefined && filled.name === form.name}
            fragrance={perfume}
          />
        )}
      </Block>
      {middle}
      {!product && (
        <Block title="Первый объём">
          <Muted style={{ fontSize: 12 }}>
            Можно сразу, можно потом. С розничной ценой объём создаётся вместе с товаром.
          </Muted>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {fields.volume && (
              <Field
                label="Объём, мл"
                value={first.volume_ml}
                onChangeText={setFirstField("volume_ml")}
                keyboardType="numeric"
                style={{ flexBasis: "46%", flexGrow: 1 }}
              />
            )}
            {fields.option && (
              <Field
                label="Вариант"
                value={first.option}
                onChangeText={setFirstField("option")}
                placeholder={kind === "accessories" ? "Чёрная, большая…" : "Оттенок, 10 г…"}
                style={{ flexBasis: "46%", flexGrow: 1 }}
              />
            )}
            <Field
              label="Розница, ₸"
              value={first.retail_price}
              onChangeText={setFirstField("retail_price")}
              keyboardType="numeric"
              style={{ flexBasis: "46%", flexGrow: 1 }}
            />
            <Field
              label="Опт, ₸"
              value={first.wholesale_price}
              onChangeText={setFirstField("wholesale_price")}
              keyboardType="numeric"
              style={{ flexBasis: "46%", flexGrow: 1 }}
            />
            <Field
              label="Кр. опт, ₸"
              value={first.bulk_price}
              onChangeText={setFirstField("bulk_price")}
              keyboardType="numeric"
              style={{ flexBasis: "46%", flexGrow: 1 }}
            />
            <Field
              label="Штрихкод"
              value={first.barcode}
              onChangeText={setFirstField("barcode")}
              keyboardType="numeric"
              style={{ flexBasis: "46%", flexGrow: 1 }}
            />
          </View>
          {fields.tester && (
            <Toggle
              label="Это тестер"
              value={first.is_tester}
              onChange={(v) => setFirst({ ...first, is_tester: v })}
            />
          )}
          <Muted style={{ fontSize: 12 }}>
            Можно оставить пустым и добавить объём в карточке. Объём с ценой создаётся показанным, а
            сам товар — как отмечено в «Показывать на сайте».
          </Muted>
          {firstProblem && (
            <Muted style={{ fontSize: 12, color: colors.warn }}>{firstProblem}</Muted>
          )}
        </Block>
      )}
      <Block>
        {tree.error && <Notice tone="error">{tree.error.message}</Notice>}
        {tree.data && (
          <SectionPicker
            label="Раздел *"
            all={tree.data}
            value={categoryId}
            onChange={(id) => setForm({ ...form, category_id: id })}
          />
        )}
        {perfume && (
          <View style={{ gap: 6 }}>
            <Field label="Тип" value={form.type} onChangeText={set("type")} autoCapitalize="none" />
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {TYPES.map((t) => (
                <Pressable key={t} onPress={() => setForm({ ...form, type: t })} hitSlop={4}>
                  <Text
                    style={{
                      color: form.type === t ? colors.ink : colors.goldDark,
                      fontFamily: fonts.sansSemi,
                    }}
                  >
                    {t}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}
        <ChipPicker
          label="Для кого"
          value={form.gender}
          allowNone="Не указано"
          options={(Object.keys(GENDER_LABELS) as Gender[]).map((g) => ({
            value: g,
            label: GENDER_LABELS[g],
          }))}
          onChange={(v) => setForm({ ...form, gender: v })}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: notesOpen }}
          onPress={() => setNotesOpen(!notesOpen)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            borderTopWidth: 1,
            borderTopColor: colors.line,
            paddingTop: 10,
          }}
        >
          <Txt style={{ fontFamily: fonts.sansBold, flex: 1 }}>Описание и ноты</Txt>
          <Ionicons
            name={notesOpen ? "chevron-up" : "chevron-down"}
            size={18}
            color={colors.muted}
          />
        </Pressable>
        {notesOpen && (
          <View style={{ gap: 12 }}>
            {suggestion}
            {perfume && (
              <>
                <View style={{ gap: 6 }}>
                  <Field
                    label="Группа ароматов"
                    value={form.category}
                    onChangeText={set("category")}
                    placeholder="Восточные, цветочные…"
                  />
                  <Suggestions
                    values={values.data?.groups}
                    current={form.category}
                    onPick={(v) => setForm({ ...form, category: v })}
                  />
                </View>
                <View style={{ gap: 6 }}>
                  <Field
                    label="Стойкость"
                    value={form.longevity}
                    onChangeText={set("longevity")}
                    placeholder="8–10 часов"
                  />
                  <Suggestions
                    values={values.data?.longevity}
                    current={form.longevity}
                    onPick={(v) => setForm({ ...form, longevity: v })}
                  />
                </View>
                <Field
                  label="Верхние ноты"
                  value={form.top_notes}
                  onChangeText={set("top_notes")}
                  hint="Через запятую"
                />
                <Field label="Ноты сердца" value={form.mid_notes} onChangeText={set("mid_notes")} />
                <Field
                  label="Базовые ноты"
                  value={form.base_notes}
                  onChangeText={set("base_notes")}
                />
              </>
            )}
            <Field
              label="Описание"
              value={form.description}
              onChangeText={set("description")}
              multiline
            />
            <Field
              label="Другие названия для поиска"
              value={form.search_names}
              onChangeText={set("search_names")}
              placeholder="соваж, баккара"
            />
          </View>
        )}
        <Toggle
          label="Показывать на сайте"
          hint={
            product
              ? undefined
              : "Новый товар пока скрыт с сайта: включите, когда у объёма будет цена."
          }
          value={form.is_active}
          onChange={(v) => setForm({ ...form, is_active: v })}
        />
        <Toggle
          label="Выбор Kyko"
          hint="В блоке «Выбор Kyko» на главной"
          value={form.is_new}
          onChange={(v) => setForm({ ...form, is_new: v })}
        />
        {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
        <Button
          title={product ? "Сохранить" : "Создать товар"}
          testID="product-save"
          loading={busy}
          disabled={!ready || (!!product && !dirty)}
          onPress={() => void submit()}
        />
      </Block>
    </>
  );
}

/** The newest entries first; the rest behind «Показать все». */
function useShowAll<T>(items: T[] | undefined, first = 10) {
  const [all, setAll] = useState(false);
  const shown = items ? (all ? items : items.slice(0, first)) : [];
  const more =
    items && items.length > first && !all ? (
      <Button
        small
        kind="ghost"
        title={`Показать все (${items.length})`}
        onPress={() => setAll(true)}
      />
    ) : null;
  return { shown, more };
}

function HistoryLine({ left, right, sub }: { left: string; right: ReactNode; sub?: ReactNode }) {
  return (
    <View style={{ gap: 2, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Txt style={{ fontSize: 14, flex: 1 }}>{left}</Txt>
        {right}
      </View>
      {sub}
    </View>
  );
}

/** How many existing values a field suggests under it. */
const SUGGESTED = 8;

/**
 * Values other products already have, the commonest first, as taps under the field: the
 * typed text narrows them, a tap puts the value in, so the catalog keeps one spelling.
 */
function Suggestions({
  values,
  current,
  onPick,
}: {
  values: NameCount[] | undefined;
  current: string;
  onPick: (value: string) => void;
}) {
  const needle = current.trim().toLowerCase();
  const shown = (values ?? [])
    .filter((v) => v.name !== current.trim() && (!needle || v.name.toLowerCase().includes(needle)))
    .slice(0, SUGGESTED);
  if (shown.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      {shown.map((v) => (
        <Pressable
          key={v.name}
          onPress={() => onPick(v.name)}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`${v.name}, товаров: ${v.count}`}
        >
          <Text style={{ color: colors.goldDark, fontFamily: fonts.sansSemi }}>
            {v.name} <Text style={{ color: colors.muted, fontFamily: fonts.sans }}>{v.count}</Text>
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Stock journal of the product: every sale, return, receipt, count, edit and import. */
function StockHistory({ productId }: { productId: number }) {
  const { data, error } = useApi<StockMovement[]>(`/admin/products/${productId}/stock-movements`);
  const { shown, more } = useShowAll(data);
  const link = (label: string, go: () => void) => (
    <Text style={{ color: colors.goldDark }} onPress={go}>
      {label}
    </Text>
  );
  return (
    <Block title="Движение склада">
      {error && <Notice tone="error">{error.message}</Notice>}
      {!data && !error && <Loader />}
      {data?.length === 0 && <Muted>Пока нет изменений остатков.</Muted>}
      {shown.map((m) => (
        <HistoryLine
          key={m.id}
          left={`${volumeLabel(m.volume_ml, m.is_tester, m.option, m.is_decant)} · ${STOCK_REASON_LABELS[m.reason]}`}
          right={
            <Txt
              style={{ fontFamily: fonts.sansBold, color: m.delta > 0 ? colors.ok : colors.danger }}
            >
              {m.delta > 0 ? `+${m.delta}` : m.delta} → {m.stock_after}
            </Txt>
          }
          sub={
            <Muted style={{ fontSize: 12 }}>
              {dateTime(m.created_at)}
              {m.user_email ? ` · ${m.user_email}` : ""}
              {m.order_id && (
                <>
                  {" "}
                  ·{" "}
                  {link(`заказ № ${m.order_id}`, () => router.push(`/admin/orders/${m.order_id}`))}
                </>
              )}
              {m.receipt_id && (
                <> · {link("документ", () => router.push(`/admin/receipts/${m.receipt_id}`))}</>
              )}
              {m.count_id && (
                <> · {link("документ", () => router.push(`/admin/counts/${m.count_id}`))}</>
              )}
              {m.note ? `\n${m.note}` : ""}
            </Muted>
          }
        />
      ))}
      {more}
    </Block>
  );
}

const FIELD_LABELS: Record<PriceField, string> = {
  cost: "Себестоимость",
  retail: "Розница",
  wholesale: "Опт",
  bulk: "Крупный опт",
};

/** Every change of the product's costs and prices: by hand, an import, a price list, a receipt. */
function PriceHistory({ productId }: { productId: number }) {
  const { data, error } = useApi<PriceChange[]>(`/admin/products/${productId}/price-history`);
  const { shown, more } = useShowAll(data);
  return (
    <Block title="История цен">
      {error && <Notice tone="error">{error.message}</Notice>}
      {!data && !error && <Loader />}
      {data?.length === 0 && <Muted>Цены пока не менялись.</Muted>}
      {shown.map((c) => {
        const up = c.old_value !== null && c.new_value !== null && c.new_value > c.old_value;
        const down = c.old_value !== null && c.new_value !== null && c.new_value < c.old_value;
        return (
          <HistoryLine
            key={c.id}
            left={`${volumeLabel(c.volume_ml, c.is_tester, c.option, c.is_decant)} · ${FIELD_LABELS[c.field]}`}
            right={
              <Txt style={{ fontSize: 14 }}>
                <Text style={{ color: colors.muted }}>
                  {c.old_value === null ? "—" : tenge(c.old_value)} →{" "}
                </Text>
                <Text
                  style={{
                    fontFamily: fonts.sansBold,
                    color: up ? colors.ok : down ? colors.danger : colors.ink,
                  }}
                >
                  {c.new_value === null ? "—" : tenge(c.new_value)}
                </Text>
              </Txt>
            }
            sub={
              <Muted style={{ fontSize: 12 }}>
                {dateTime(c.created_at)} · {c.source}
                {c.user_email ? ` · ${c.user_email}` : ""}
              </Muted>
            }
          />
        );
      })}
      {more}
    </Block>
  );
}
