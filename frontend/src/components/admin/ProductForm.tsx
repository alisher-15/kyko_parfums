"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ErrorBox, Field, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { CURRENCY, GENDER_LABELS } from "@/lib/format";
import type { AdminCategory, AdminProduct, AdminVariant, Brand, FieldValues, Gender } from "@/lib/types";
import { useApi } from "@/lib/use-api";
import { BrandPicker } from "./BrandPicker";
import { ImageUpload } from "./ImageUpload";
import { choiceFor, hasFacts, type SuggestionChoice } from "./CardSuggestionPanel";
import { NewProductSuggestion } from "./NewProductSuggestion";
import { SectionSelect } from "./SectionSelect";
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

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

export type FormState = {
  brand_id: string;
  category_id: string;
  name: string;
  type: string;
  category: string;
  gender: Gender | "";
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

export function toForm(p?: AdminProduct): FormState {
  return {
    brand_id: p ? String(p.brand_id) : "",
    category_id: p?.category_id ? String(p.category_id) : "",
    name: p?.name ?? "",
    type: p?.type ?? "",
    category: p?.category ?? "",
    gender: p?.gender ?? "",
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

/** «Создать похожий»: a new product's form with another's brand, section, type, gender, group,
 * longevity, notes and description; the name, photo and volumes are its own. */
export function likeForm(p: AdminProduct): Partial<FormState> {
  const f = toForm(p);
  return {
    brand_id: f.brand_id,
    category_id: f.category_id,
    type: f.type,
    gender: f.gender,
    category: f.category,
    longevity: f.longevity,
    top_notes: f.top_notes,
    mid_notes: f.mid_notes,
    base_notes: f.base_notes,
    description: f.description,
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

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(/\s/g, "").replace(",", ".")));

export function ProductForm({
  product,
  initial,
  onSaved,
  onDirtyChange,
}: {
  product?: AdminProduct;
  /** A new product's fields filled in beforehand («Создать похожий»). */
  initial?: Partial<FormState>;
  onSaved: (p: AdminProduct) => void;
  /** The form has edits not saved yet (the page's leave guard). */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const brands = useApi<Brand[]>("/admin/brands");
  const tree = useApi<AdminCategory[]>("/admin/categories");
  // The groups and longevities other products have: one spelling instead of three.
  const values = useApi<FieldValues>("/admin/products/field-values");
  const [start] = useState<FormState>(() => ({ ...toForm(product), ...(product ? {} : initial) }));
  const [form, setForm] = useState<FormState>(start);
  const [saved, setSaved] = useState<FormState>(start);
  const [first, setFirst] = useState<FirstVolume>(NO_VOLUME);
  // Shown or hidden from outside the form (the edit page's «Показать на сайте»): take it over, so
  // the next «Сохранить изменения» doesn't hide the product again. Other unsaved edits stay, and
  // the change doesn't count as an unsaved one.
  const [seenActive, setSeenActive] = useState(product?.is_active);
  if (product && product.is_active !== seenActive) {
    setSeenActive(product.is_active);
    setForm({ ...form, is_active: product.is_active });
    setSaved({ ...saved, is_active: product.is_active });
  }
  // A new product starts in the first perfume section, as the shop is mostly perfumes.
  const defaultSection = tree.data?.find((c) => c.parent_id === null && c.kind === "perfume");
  const categoryId = form.category_id || (!product && defaultSection ? String(defaultSection.id) : "");
  // Perfume fields (concentration, olfactory group, longevity, notes) only for perfumes.
  const kind = tree.data?.find((c) => String(c.id) === categoryId)?.kind ?? "perfume";
  const perfume = kind === "perfume";
  const fields = {
    volume: kind !== "accessories",
    option: kind !== "perfume",
    tester: kind !== "accessories",
  };
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // A new product's «Фото и описание из базы ароматов»: the chosen fragrance, what it wrote into
  // the form (replaced only while nobody changed it), and what the owner's own text kept.
  const [choice, setChoice] = useState<SuggestionChoice>(() => choiceFor(null));
  const [filled, setFilled] = useState<Filled>({});
  const [kept, setKept] = useState<FillKey[]>([]);
  const [brandFilled, setBrandFilled] = useState<string | null>(null);
  const [brandNote, setBrandNote] = useState<string | null>(null);
  // A photo already taken into the shop: a second «Создать» after an error doesn't take it again.
  const tookPhoto = useRef<{ src: string; url: string } | null>(null);
  const fillable = (f: FormState): Fields => ({
    name: f.name,
    type: f.type,
    gender: f.gender,
    category: f.category,
    top_notes: f.top_notes,
    mid_notes: f.mid_notes,
    base_notes: f.base_notes,
    description: f.description,
  });
  const withFill = (f: FormState, r: FillResult): FormState => ({ ...f, ...r.form, gender: r.form.gender as Gender | "" });

  const take = (picked: SuggestionChoice) => {
    const c = nextChoice(choice, picked, !!form.image_url, hasFacts(choice.card));
    const r = fillFields(fillable(form), filled, offeredFields(c, perfume));
    let next = withFill(form, r);
    let note: string | null = null;
    if (c.card?.brand && takesFields(c) && (!form.brand_id || form.brand_id === brandFilled)) {
      const b = brandFor(brands.data ?? [], c.card.brand);
      if (b) {
        next = { ...next, brand_id: String(b.id) };
        setBrandFilled(String(b.id));
      } else {
        note = `Бренда «${c.card.brand}» нет в списке: выберите его или создайте.`;
        // A brand an earlier link picked is not this fragrance's.
        if (form.brand_id && form.brand_id === brandFilled) {
          next = { ...next, brand_id: "" };
          setBrandFilled(null);
        }
      }
    }
    setForm(next);
    setFilled(r.filled);
    setKept(r.kept);
    setBrandNote(note);
    setChoice(c);
  };

  const replace = () => {
    const r = replaceKept(fillable(form), filled, offeredFields(choice, perfume), kept);
    setForm(withFill(form, r));
    setFilled(r.filled);
    setKept([]);
  };

  // A suggestion's photo is taken at «Создать»: until then it counts as an unsaved edit too.
  const dirty =
    JSON.stringify(form) !== JSON.stringify(saved) ||
    (!product && JSON.stringify(first) !== JSON.stringify(NO_VOLUME)) ||
    (!product && perfume && !!choice.card && choice.usePhoto);
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const firstPriced = (num(first.retail_price) ?? 0) > 0;
  // Something typed in «Первый объём» (a volume, a barcode, a price) is never dropped silently: with
  // no valid retail price the form says so instead of creating the product without it.
  const firstTyped = (["volume_ml", "option", "retail_price", "wholesale_price", "bulk_price", "barcode"] as const).some(
    (k) => first[k].trim() !== "",
  );
  const firstProblem =
    product || !firstTyped
      ? null
      : !firstPriced
        ? "Первый объём: укажите розничную цену больше 0 или очистите его поля"
        : kind === "perfume" && !num(first.volume_ml)
          ? "Первый объём: укажите объём в мл"
          : null;
  // «Показывать на сайте» is the owner's own tick: a price typed here never publishes the product.
  const setFirstField = (key: keyof FirstVolume) => (e: { target: { value: string } }) =>
    setFirst({ ...first, [key]: e.target.value });

  const set =
    (key: keyof FormState) =>
    (e: { target: { value: string } }) =>
      setForm({ ...form, [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.brand_id) {
      setMsg({ ok: false, text: "Выберите бренд из списка или создайте новый" });
      return;
    }
    if (firstProblem) {
      setMsg({ ok: false, text: firstProblem });
      return;
    }
    setBusy(true);
    setMsg(null);
    const nullIfEmpty = (s: string) => (s.trim() ? s.trim() : null);
    const body = {
      brand_id: Number(form.brand_id),
      category_id: categoryId ? Number(categoryId) : null,
      name: form.name.trim(),
      type: nullIfEmpty(form.type),
      category: nullIfEmpty(form.category),
      gender: form.gender || null,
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
      !product && firstPriced
        ? {
            volume_ml: fields.volume ? num(first.volume_ml) : null,
            option: fields.option ? first.option.trim() : "",
            is_tester: fields.tester && first.is_tester,
            retail_price: num(first.retail_price),
            wholesale_price: num(first.wholesale_price),
            bulk_price: num(first.bulk_price),
            stock: 0,
            is_active: true,
          }
        : null;
    // The suggestion's photo goes into the shop's storage first; when it can't, the product is
    // made without it (keeping a photo the owner uploaded) and the owner is told.
    let photoNote: string | null = null;
    const photo = !product && perfume && choice.card && choice.usePhoto ? choice.card.image_url : null;
    if (photo) {
      try {
        if (tookPhoto.current?.src !== photo) {
          const url = (await api<{ url: string }>("/admin/cards/photo", { body: { image_url: photo } })).url;
          tookPhoto.current = { src: photo, url };
        }
        body.image_url = tookPhoto.current.url;
      } catch (err) {
        photoNote = `Фото из базы ароматов не скачалось (${err instanceof Error ? err.message : String(err)}): добавьте его в карточке.`;
      }
    }
    try {
      const result = product
        ? await api<AdminProduct>(`/admin/products/${product.id}`, { method: "PATCH", body })
        : await api<AdminProduct>("/admin/products", { body: volume ? { ...body, variants: [volume] } : body });
      // The barcode of the first volume goes on after the product is made.
      const code = first.barcode.trim();
      if (volume && code) {
        const made = result.variants.find(
          (v: AdminVariant) =>
            !v.is_decant &&
            v.is_tester === volume.is_tester &&
            v.volume_ml === volume.volume_ml &&
            (v.option ?? "") === volume.option,
        );
        try {
          if (!made) throw new Error("объём не найден");
          await api(`/admin/variants/${made.id}/barcodes`, { body: { code } });
        } catch (err) {
          alert(`Товар создан, но штрихкод ${code} не добавлен: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // The form shows what the server keeps (trimmed, normalized).
      setForm(toForm(result));
      setSaved(toForm(result));
      setFirst(NO_VOLUME);
      setChoice(choiceFor(null));
      setFilled({});
      setKept([]);
      if (photoNote) alert(`Товар создан. ${photoNote}`);
      setMsg({ ok: true, text: "Сохранено" });
      onSaved(result);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="card grid gap-6 p-6 lg:grid-cols-[240px_1fr]">
      <div>
        <span className="label">Главное фото</span>
        <ImageUpload
          value={form.image_url}
          onChange={(url) => {
            setForm((f) => ({ ...f, image_url: url }));
            // An uploaded photo is the product's: the suggestion's no longer takes its place.
            if (url) setChoice((c) => ({ ...c, usePhoto: false }));
          }}
          seed={product?.id ?? 0}
        />
      </div>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Бренд">
            <BrandPicker
              brands={brands.data ?? []}
              value={form.brand_id}
              onChange={(id) => {
                setForm({ ...form, brand_id: id });
                setBrandNote(null);
              }}
              onCreated={() => brands.reload()}
            />
          </Field>
          <Field label="Название">
            <input className="input" required value={form.name} onChange={set("name")} />
          </Field>
          <SectionSelect
            tree={tree.data}
            value={categoryId}
            onChange={(id) => setForm({ ...form, category_id: id })}
            placeholder="— выберите —"
            hint="Где товар в каталоге: «Парфюмерия», «Наборы», «Макияж / Губы»…"
            required
          />
          {perfume && (
            <Field label="Тип">
              <input className="input" list="product-types" value={form.type} onChange={set("type")} />
              <datalist id="product-types">
                {TYPES.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </Field>
          )}
          <Field label="Пол">
            <select className="input" value={form.gender} onChange={set("gender")}>
              <option value="">—</option>
              {(Object.keys(GENDER_LABELS) as Gender[]).map((g) => (
                <option key={g} value={g}>
                  {GENDER_LABELS[g]}
                </option>
              ))}
            </select>
          </Field>
          {perfume && (
            <>
              <Field label="Группа ароматов" hint="Выберите из списка, чтобы фильтр в каталоге не дробился">
                <input className="input" list="product-groups" value={form.category} onChange={set("category")} />
                <datalist id="product-groups">
                  {values.data?.groups.map((v) => (
                    <option key={v.name} value={v.name}>
                      {`${v.count} шт.`}
                    </option>
                  ))}
                </datalist>
              </Field>
              <Field label="Стойкость">
                <input className="input" list="product-longevity" value={form.longevity} onChange={set("longevity")} />
                <datalist id="product-longevity">
                  {values.data?.longevity.map((v) => (
                    <option key={v.name} value={v.name}>
                      {`${v.count} шт.`}
                    </option>
                  ))}
                </datalist>
              </Field>
            </>
          )}
        </div>
        {!product && (
          <NewProductSuggestion
            brand={brands.data?.find((b) => String(b.id) === form.brand_id)?.name ?? ""}
            name={form.name}
            type={perfume && filled.type !== form.type ? form.type : ""}
            barcode={first.barcode}
            choice={choice}
            onChoice={take}
            kept={kept}
            onReplace={replace}
            hasPhoto={!!form.image_url}
            brandNote={brandNote}
            nameIsSuggestion={filled.name !== undefined && filled.name === form.name}
            fragrance={perfume}
          />
        )}
        {perfume && (
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Верхние ноты" hint="Через запятую">
              <textarea className="input min-h-20" value={form.top_notes} onChange={set("top_notes")} />
            </Field>
            <Field label="Ноты сердца">
              <textarea className="input min-h-20" value={form.mid_notes} onChange={set("mid_notes")} />
            </Field>
            <Field label="Базовые ноты">
              <textarea className="input min-h-20" value={form.base_notes} onChange={set("base_notes")} />
            </Field>
          </div>
        )}
        <Field label="Описание">
          <textarea className="input min-h-28" value={form.description} onChange={set("description")} />
        </Field>
        <Field
          label="Другие названия для поиска"
          hint="Через запятую: «соваж», «баккара». Русское написание и опечатки сайт понимает и без них"
        >
          <input className="input" value={form.search_names} onChange={set("search_names")} />
        </Field>
        {!product && (
          <fieldset className="rounded-xl border border-line p-3">
            <legend className="px-1 text-sm font-semibold">
              Первый объём <span className="font-normal text-muted">— можно сразу, можно потом</span>
            </legend>
            <div className="grid gap-3 sm:grid-cols-3">
              {fields.volume && (
                <Field label="Объём, мл">
                  <input className="input" inputMode="numeric" value={first.volume_ml} onChange={setFirstField("volume_ml")} />
                </Field>
              )}
              {fields.option && (
                <Field label="Вариант">
                  <input
                    className="input"
                    placeholder={kind === "accessories" ? "Чёрная, большая…" : "Оттенок, 10 г…"}
                    value={first.option}
                    onChange={setFirstField("option")}
                  />
                </Field>
              )}
              <Field label={`Розница, ${CURRENCY}`}>
                <input className="input" inputMode="decimal" value={first.retail_price} onChange={setFirstField("retail_price")} />
              </Field>
              <Field label={`Опт, ${CURRENCY}`}>
                <input className="input" inputMode="decimal" value={first.wholesale_price} onChange={setFirstField("wholesale_price")} />
              </Field>
              <Field label={`Кр. опт, ${CURRENCY}`}>
                <input className="input" inputMode="decimal" value={first.bulk_price} onChange={setFirstField("bulk_price")} />
              </Field>
              <Field label="Штрихкод первого объёма">
                <input className="input" inputMode="numeric" value={first.barcode} onChange={setFirstField("barcode")} />
              </Field>
            </div>
            {fields.tester && (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-gold"
                  checked={first.is_tester}
                  onChange={(e) => setFirst({ ...first, is_tester: e.target.checked })}
                />
                Это тестер
              </label>
            )}
            <p className="mt-2 text-xs text-muted">
              Можно оставить пустым и добавить объём в карточке после сохранения. Объём с ценой создаётся показанным,
              а сам товар — как отмечено ниже.
            </p>
            {firstProblem && (
              <p className="mt-1 text-xs font-semibold text-amber-800" role="status">
                {firstProblem}
              </p>
            )}
          </fieldset>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={form.is_active}
            onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
          />
          Показывать на сайте
        </label>
        {!product && (
          <p className="-mt-2 text-xs text-muted">
            Новый товар пока скрыт с сайта: отметьте галочку, когда у объёма будет цена.
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={form.is_new}
            onChange={(e) => setForm({ ...form, is_new: e.target.checked })}
          />
          Выбор Kyko — показывать в блоке «Выбор Kyko» на главной
        </label>
        {msg && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}
        {/* Until the brands and sections are loaded their lists have no choice: the form would not send. */}
        <button
          className="btn btn-primary"
          disabled={busy || !brands.data || !tree.data}
        >
          {product ? "Сохранить изменения" : "Создать товар"}
        </button>
      </div>
    </form>
  );
}
