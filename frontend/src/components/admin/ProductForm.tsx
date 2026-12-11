"use client";

import { useState, type FormEvent } from "react";
import { ErrorBox, Field, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { GENDER_LABELS } from "@/lib/format";
import type { AdminCategory, AdminProduct, Brand, FieldValues, Gender } from "@/lib/types";
import { useApi } from "@/lib/use-api";
import { ImageUpload } from "./ImageUpload";
import { SectionSelect } from "./SectionSelect";

const TYPES = ["EDP", "EDT", "Parfum", "Extrait", "EDC"];

type FormState = {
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

function toForm(p?: AdminProduct): FormState {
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

export function ProductForm({
  product,
  onSaved,
}: {
  product?: AdminProduct;
  onSaved: (p: AdminProduct) => void;
}) {
  const brands = useApi<Brand[]>("/admin/brands");
  const tree = useApi<AdminCategory[]>("/admin/categories");
  // The groups and longevities other products have: one spelling instead of three.
  const values = useApi<FieldValues>("/admin/products/field-values");
  const [form, setForm] = useState<FormState>(() => toForm(product));
  // Shown or hidden from outside the form (the edit page's «Показать на сайте»): take it over, so
  // the next «Сохранить изменения» doesn't hide the product again. Other unsaved edits stay.
  const [seenActive, setSeenActive] = useState(product?.is_active);
  if (product && product.is_active !== seenActive) {
    setSeenActive(product.is_active);
    setForm({ ...form, is_active: product.is_active });
  }
  // A new product starts in the first perfume section, as the shop is mostly perfumes.
  const defaultSection = tree.data?.find((c) => c.parent_id === null && c.kind === "perfume");
  const categoryId = form.category_id || (!product && defaultSection ? String(defaultSection.id) : "");
  // Perfume fields (concentration, olfactory group, longevity, notes) only for perfumes.
  const kind = tree.data?.find((c) => String(c.id) === categoryId)?.kind ?? "perfume";
  const perfume = kind === "perfume";
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const set =
    (key: keyof FormState) =>
    (e: { target: { value: string } }) =>
      setForm({ ...form, [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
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
    try {
      const saved = product
        ? await api<AdminProduct>(`/admin/products/${product.id}`, { method: "PATCH", body })
        : await api<AdminProduct>("/admin/products", { body });
      // The form shows what the server keeps (trimmed, normalized).
      setForm(toForm(saved));
      setMsg({ ok: true, text: "Сохранено" });
      onSaved(saved);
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
          onChange={(url) => setForm({ ...form, image_url: url })}
          seed={product?.id ?? 0}
        />
      </div>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Бренд">
            <select className="input" required value={form.brand_id} onChange={set("brand_id")}>
              <option value="">— выберите —</option>
              {brands.data?.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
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
        <button className="btn btn-primary" disabled={busy || !brands.data || !tree.data}>
          {product ? "Сохранить изменения" : "Создать товар"}
        </button>
      </div>
    </form>
  );
}
