"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ImageUpload } from "@/components/admin/ImageUpload";
import { ErrorBox, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import type { Brand } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function AdminBrandsPage() {
  const { data, error, reload } = useApi<Brand[]>("/admin/brands");
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const [onlyTop, setOnlyTop] = useState(false);
  const [noLogo, setNoLogo] = useState(false);
  // Brands with no products (left after a merge or a brand made in place for an abandoned product).
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const [byCount, setByCount] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      await api("/admin/brands", { body: { name } });
      setName("");
      reload();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const all = data ?? [];
  const brands = all
    .filter(
      (b) =>
        b.name.toLowerCase().includes(filter.toLowerCase()) &&
        (!onlyTop || b.is_top) &&
        (!noLogo || !b.logo_url) &&
        (!onlyEmpty || b.product_count === 0),
    )
    .sort((a, b) => (byCount ? b.product_count - a.product_count : 0) || a.name.localeCompare(b.name, "ru"));

  return (
    <>
      <AdminHeader title={`Бренды${data ? ` · ${data.length}` : ""}`} />
      <div className="card mb-4 flex flex-wrap items-center gap-3 p-3">
        <form onSubmit={create} className="flex flex-1 gap-2">
          <input
            className="input max-w-xs"
            placeholder="Новый бренд"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn btn-primary btn-sm">Добавить</button>
        </form>
        <input
          className="input max-w-xs"
          placeholder="Фильтр"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={onlyTop}
            onChange={(e) => setOnlyTop(e.target.checked)}
          />
          Только на главной
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={noLogo}
            onChange={(e) => setNoLogo(e.target.checked)}
          />
          Без логотипа
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-gold"
            checked={onlyEmpty}
            onChange={(e) => setOnlyEmpty(e.target.checked)}
          />
          Пустые
        </label>
        <select
          className="input w-auto"
          aria-label="Порядок брендов"
          value={byCount ? "count" : "name"}
          onChange={(e) => setByCount(e.target.value === "count")}
        >
          <option value="name">По названию</option>
          <option value="count">По числу товаров</option>
        </select>
      </div>
      <p className="mb-4 text-sm text-muted">
        «На главной» — бренд в строке «Бренды» на главной и в «Ниша и люкс». Дорогие дома (Creed, Tom
        Ford, Amouage, Kilian, Xerjoff…) отмечаются сами, когда бренд появляется; галочку можно снять
        или поставить любому.
      </p>
      {(msg || error) && (
        <div className="mb-4">
          <ErrorBox>{msg ?? error?.message}</ErrorBox>
        </div>
      )}
      {!data && !error && <Spinner />}
      {data && (
        <div className="card overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>Логотип</th>
                <th>Название</th>
                <th>Товаров</th>
                <th>На главной</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {brands.map((b) => (
                <BrandRow key={b.id} brand={b} others={all} onChanged={reload} onError={setMsg} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function BrandRow({
  brand,
  others,
  onChanged,
  onError,
}: {
  brand: Brand;
  others: Brand[];
  onChanged: () => void;
  onError: (msg: string | null) => void;
}) {
  const [name, setName] = useState(brand.name);
  const [logo, setLogo] = useState(brand.logo_url);
  // Saved on click; shown at once, put back if the server says no.
  const [top, setTop] = useState(brand.is_top);
  const [merging, setMerging] = useState(false);
  const [into, setInto] = useState("");
  const dirty = name !== brand.name;

  const run = async (fn: () => Promise<unknown>) => {
    onError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <tr>
      <td>
        {/* The logo is saved as soon as it is uploaded (or removed). */}
        <ImageUpload
          compact
          kind="original"
          value={logo}
          onChange={(url) => {
            const before = logo;
            setLogo(url);
            void run(() =>
              api(`/admin/brands/${brand.id}`, { method: "PATCH", body: { logo_url: url } }).catch((err) => {
                setLogo(before);
                throw err;
              }),
            );
          }}
          seed={brand.id}
        />
      </td>
      <td>
        <input aria-label="Название бренда" className="input max-w-xs" value={name} onChange={(e) => setName(e.target.value)} />
      </td>
      <td>
        <Link href={`/admin/products?brand_id=${brand.id}`} className="hover:text-gold">
          {brand.product_count}
        </Link>
      </td>
      <td>
        <input
          type="checkbox"
          className="accent-gold"
          aria-label={`${brand.name}: на главной`}
          checked={top}
          onChange={(e) => {
            const next = e.target.checked;
            setTop(next);
            void run(() =>
              api(`/admin/brands/${brand.id}`, { method: "PATCH", body: { is_top: next } }).catch((err) => {
                setTop(!next);
                throw err;
              }),
            );
          }}
        />
      </td>
      <td className="whitespace-nowrap">
        <div className="flex gap-1">
          <button
            className="btn btn-primary btn-sm"
            disabled={!dirty}
            onClick={() =>
              run(() =>
                api(`/admin/brands/${brand.id}`, { method: "PATCH", body: { name } }),
              )
            }
          >
            Сохранить
          </button>
          <button
            className="btn btn-danger btn-sm"
            disabled={brand.product_count > 0}
            title={brand.product_count > 0 ? "Сначала удалите товары бренда" : "Удалить"}
            onClick={() =>
              confirm(`Удалить бренд «${brand.name}»?`) &&
              run(() => api(`/admin/brands/${brand.id}`, { method: "DELETE" }))
            }
          >
            ✕
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setMerging((m) => !m)}>
            Объединить с…
          </button>
        </div>
        {merging && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select
              className="input w-56"
              aria-label={`${brand.name}: объединить с брендом`}
              value={into}
              onChange={(e) => setInto(e.target.value)}
            >
              <option value="">Выберите бренд</option>
              {others
                .filter((o) => o.id !== brand.id)
                .sort((a, b) => a.name.localeCompare(b.name, "ru"))
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} · {o.product_count}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!into}
              onClick={() => {
                const target = others.find((o) => String(o.id) === into);
                if (!target) return;
                if (
                  !confirm(
                    `Перенести товары «${brand.name}» (${brand.product_count}) в «${target.name}» и удалить бренд «${brand.name}»?`,
                  )
                )
                  return;
                void run(() =>
                  api(`/admin/brands/${brand.id}/merge`, { body: { into_id: target.id } }),
                );
              }}
            >
              Объединить
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}
