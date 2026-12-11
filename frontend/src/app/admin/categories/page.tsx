"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { ImageUpload } from "@/components/admin/ImageUpload";
import { ErrorBox, Spinner } from "@/components/ui";
import { api } from "@/lib/api";
import { KIND_LABELS, childrenOf, moveQuestion, pathOf, sectionChoices } from "@/lib/categories";
import { plural } from "@/lib/format";
import type { AdminCategory, CategoryKind } from "@/lib/types";
import { useApi } from "@/lib/use-api";

// Section → group → kind («Макияж» → «Губы» → «Помада»), as on the server.
const MAX_DEPTH = 3;
const KINDS = Object.keys(KIND_LABELS) as CategoryKind[];

type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

/**
 * The catalog tree: the sections are the tiles at the top of the home page (with their picture),
 * the groups the chips on a section's page. A section decides which fields its products have
 * (perfumes: concentration, notes, olfactory group).
 */
export default function AdminCategoriesPage() {
  const { data, error, reload } = useApi<AdminCategory[]>("/admin/categories");
  const [msg, setMsg] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CategoryKind>("cosmetics");
  const [hideEmpty, setHideEmpty] = useState(false);
  // Sections are folded: their groups open on «▸». The open ones; «Развернуть все» opens every
  // section, and a section folded afterwards folds alone.
  const [openIds, setOpenIds] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setOpenIds((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const run: Run = async (fn) => {
    setMsg(null);
    try {
      await fn();
      reload();
      return true;
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const createSection = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("/admin/categories", { body: { name, kind } }))) setName("");
  };

  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Spinner />;

  return (
    <div className="max-w-4xl space-y-4">
      <AdminHeader title="Разделы" />
      <p className="text-sm text-muted">
        Разделы — это плитки вверху главной страницы (как в Kaspi) в этом порядке, группы внутри —
        подборки на странице раздела. Раздел или группа без товаров на сайте не показываются. У
        раздела можно задать картинку плитки: квадратную, предмет на белом или прозрачном фоне; без
        неё на плитке будет фото одного из его товаров. Тип раздела задаёт поля товара: у парфюмерии
        есть концентрация (EDP, EDT), ноты и группа ароматов, у косметики их нет. Уровней не
        больше трёх: раздел → группа → вид (Макияж → Губы → Помада).
      </p>

      <form onSubmit={createSection} className="card flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-48 flex-1">
          <span className="label">Новый раздел</span>
          <input
            className="input"
            required
            maxLength={128}
            placeholder="Например, Для мужчин"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          <span className="label">Тип</span>
          <select
            className="input w-auto"
            value={kind}
            onChange={(e) => setKind(e.target.value as CategoryKind)}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <button className="btn btn-primary">Добавить раздел</button>
      </form>

      {msg && <ErrorBox>{msg}</ErrorBox>}

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            className="accent-gold"
            checked={hideEmpty}
            onChange={(e) => setHideEmpty(e.target.checked)}
          />
          Скрыть пустые
        </label>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpenIds(new Set(childrenOf(data, null).map((c) => c.id)))}>
          Развернуть все
        </button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOpenIds(new Set())}>
          Свернуть все
        </button>
      </div>

      <div className="space-y-3">
        {childrenOf(data, null)
          .filter((section) => !hideEmpty || section.product_count > 0)
          .map((section) => (
            <div key={section.id} className="card p-2">
              <Node
                node={section}
                all={data}
                run={run}
                hideEmpty={hideEmpty}
                open={openIds.has(section.id)}
                onToggle={() => toggle(section.id)}
              />
            </div>
          ))}
      </div>
    </div>
  );
}

function Node({
  node,
  all,
  run,
  hideEmpty,
  open: sectionOpen,
  onToggle,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  run: Run;
  hideEmpty: boolean;
  /** A section's groups are shown (the page keeps which). */
  open: boolean;
  onToggle: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "add" | "move">("view");
  const depth = pathOf(all, node.id).length;
  // Only a section folds: its groups are few and shown whole once it is open.
  const open = depth > 1 || sectionOpen;
  const allChildren = childrenOf(all, node.id);
  const children = allChildren.filter((c) => !hideEmpty || c.product_count > 0);
  const siblings = childrenOf(all, node.parent_id);
  const index = siblings.findIndex((c) => c.id === node.id);
  const empty = allChildren.length === 0 && node.product_count === 0;

  const move = (direction: "up" | "down") =>
    run(() =>
      api(`/admin/categories/${node.id}/move`, {
        body: {},
        query: { direction },
      }),
    );
  const remove = () => {
    if (!confirm(`Удалить «${node.name}»?`)) return;
    void run(() => api(`/admin/categories/${node.id}`, { method: "DELETE" }));
  };

  return (
    <div>
      <div
        className={`flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 ${depth === 1 ? "bg-cream" : ""}`}
        style={{ marginLeft: (depth - 1) * 24 }}
      >
        {depth === 1 && (
          <button
            type="button"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-white hover:text-ink disabled:opacity-30"
            disabled={allChildren.length === 0}
            aria-expanded={allChildren.length ? open : undefined}
            aria-label={`${node.name}: ${open ? "свернуть" : "развернуть"} группы`}
            onClick={onToggle}
          >
            {open ? "▾" : "▸"}
          </button>
        )}
        {depth === 1 && (
          <span className="h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-line bg-white">
            {node.image_url && (
              <img src={node.image_url} alt="" className="h-full w-full object-contain" />
            )}
          </span>
        )}
        <div className="min-w-40 flex-1">
          <span className={depth === 1 ? "font-serif text-lg font-semibold" : "font-medium"}>
            {node.name}
          </span>
          {depth === 1 && <span className="chip ml-2">{KIND_LABELS[node.kind]}</span>}
          <Link
            href={`/admin/products?category_id=${node.id}`}
            className="ml-2 text-xs text-muted hover:text-ink"
          >
            {node.product_count} {plural(node.product_count, "товар", "товара", "товаров")}
          </Link>
          {depth === 1 && !open && allChildren.length > 0 && (
            <span className="ml-2 text-xs text-muted">
              · {allChildren.length} {plural(allChildren.length, "группа", "группы", "групп")}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={index <= 0}
            onClick={() => move("up")}
            aria-label={`${node.name}: выше`}
          >
            ↑
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={index === siblings.length - 1}
            onClick={() => move("down")}
            aria-label={`${node.name}: ниже`}
          >
            ↓
          </button>
          {depth < MAX_DEPTH && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setMode("add")}>
              + {depth === 1 ? "Группа" : "Вид"}
            </button>
          )}
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setMode("edit")}>
            Изменить
          </button>
          {node.product_count > 0 && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setMode("move")}>
              Перенести все товары в…
            </button>
          )}
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={!empty}
            title={empty ? undefined : "Сначала перенесите товары и удалите группы внутри"}
            onClick={remove}
          >
            Удалить
          </button>
        </div>
      </div>

      {mode === "add" && (
        <AddChild
          parent={node}
          run={run}
          onDone={(added) => {
            setMode("view");
            // The new group is shown: its section opens.
            if (added && depth === 1 && !sectionOpen) onToggle();
          }}
          depth={depth}
        />
      )}
      {mode === "move" && (
        <MoveProducts node={node} all={all} run={run} onDone={() => setMode("view")} depth={depth} />
      )}
      {mode === "edit" && (
        <EditNode node={node} all={all} run={run} onDone={() => setMode("view")} depth={depth} />
      )}

      {open &&
        children.map((c) => (
          <Node
            key={c.id}
            node={c}
            all={all}
            run={run}
            hideEmpty={hideEmpty}
            open
            onToggle={onToggle}
          />
        ))}
    </div>
  );
}

function AddChild({
  parent,
  depth,
  run,
  onDone,
}: {
  parent: AdminCategory;
  depth: number;
  run: Run;
  onDone: (added: boolean) => void;
}) {
  const [name, setName] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api("/admin/categories", { body: { name, parent_id: parent.id } }));
    if (ok) onDone(true);
  };
  return (
    <form
      onSubmit={submit}
      className="my-1 flex flex-wrap items-center gap-2 px-3"
      style={{ marginLeft: depth * 24 }}
    >
      <input
        className="input max-w-xs"
        required
        autoFocus
        maxLength={128}
        placeholder={`Новая группа в «${parent.name}»`}
        aria-label={`Новая группа в «${parent.name}»`}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <button className="btn btn-primary btn-sm">Добавить</button>
      <button type="button" className="btn btn-outline btn-sm" onClick={() => onDone(false)}>
        Отмена
      </button>
    </form>
  );
}

function EditNode({
  node,
  all,
  depth,
  run,
  onDone,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  depth: number;
  run: Run;
  onDone: () => void;
}) {
  const [name, setName] = useState(node.name);
  const [parent, setParent] = useState(node.parent_id === null ? "" : String(node.parent_id));
  const [kind, setKind] = useState<CategoryKind>(node.kind);
  const [image, setImage] = useState<string | null>(node.image_url);
  // Where it can go: not into itself or below itself (the server also checks the depth).
  const below = new Set<number>();
  const collect = (id: number) => {
    below.add(id);
    childrenOf(all, id).forEach((c) => collect(c.id));
  };
  collect(node.id);
  const targets = all.filter((c) => !below.has(c.id) && pathOf(all, c.id).length < MAX_DEPTH);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { name };
    const parentId = parent === "" ? null : Number(parent);
    if (parentId !== node.parent_id) body.parent_id = parentId;
    if (parentId === null && kind !== node.kind) body.kind = kind;
    if (image !== node.image_url) body.image_url = image;
    if (await run(() => api(`/admin/categories/${node.id}`, { method: "PATCH", body }))) onDone();
  };

  return (
    <form
      onSubmit={submit}
      className="my-1 flex flex-wrap items-end gap-2 rounded-xl border border-line px-3 py-3"
      style={{ marginLeft: (depth - 1) * 24 }}
    >
      <label className="min-w-40 flex-1">
        <span className="label">Название</span>
        <input
          className="input"
          required
          maxLength={128}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        <span className="label">Где</span>
        <select className="input w-auto" value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">Отдельный раздел</option>
          {targets.map((c) => (
            <option key={c.id} value={c.id}>
              {"   ".repeat(pathOf(all, c.id).length - 1)}
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {parent === "" && (
        <label>
          <span className="label">Тип</span>
          <select
            className="input w-auto"
            value={kind}
            onChange={(e) => setKind(e.target.value as CategoryKind)}
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      {parent === "" && (
        <div className="w-full">
          <span className="label">Картинка плитки на главной</span>
          <div className="max-w-56">
            <ImageUpload value={image} onChange={setImage} seed={node.id} compact />
          </div>
        </div>
      )}
      <button className="btn btn-primary btn-sm">Сохранить</button>
      <button type="button" className="btn btn-outline btn-sm" onClick={onDone}>
        Отмена
      </button>
    </form>
  );
}

/**
 * «Перенести все товары в…»: the products of this node and of all its groups go to another node,
 * so the section can be emptied and deleted. Not into itself or its own groups.
 */
function MoveProducts({
  node,
  all,
  depth,
  run,
  onDone,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  depth: number;
  run: Run;
  onDone: () => void;
}) {
  const [target, setTarget] = useState("");
  const inside = new Set<number>();
  const collect = (id: number) => {
    inside.add(id);
    childrenOf(all, id).forEach((c) => collect(c.id));
  };
  collect(node.id);
  const targets = sectionChoices(all, { showAll: true }).options.filter((c) => !inside.has(c.id));
  const count = node.product_count;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const to = targets.find((c) => String(c.id) === target);
    if (!to) return;
    if (!confirm(moveQuestion(all, { from: node.id, to: to.id, count }))) return;
    const body = { target_id: Number(target) };
    if (await run(() => api(`/admin/categories/${node.id}/move-products`, { body }))) onDone();
  };
  return (
    <form
      onSubmit={submit}
      className="my-1 flex flex-wrap items-end gap-2 rounded-xl border border-line px-3 py-3"
      style={{ marginLeft: (depth - 1) * 24 }}
    >
      <label className="min-w-56 flex-1">
        <span className="label">
          Перенести {count} {plural(count, "товар", "товара", "товаров")}
          {childrenOf(all, node.id).length ? " (с группами)" : ""} в
        </span>
        <select className="input" required value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">— выберите раздел —</option>
          {targets.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <button className="btn btn-primary btn-sm" disabled={!target}>
        Перенести
      </button>
      <button type="button" className="btn btn-outline btn-sm" onClick={onDone}>
        Отмена
      </button>
    </form>
  );
}
