import { useQueryClient } from "@tanstack/react-query";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Stack, router } from "expo-router";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { ImageUpload } from "@/components/admin/image-upload";
import { AdminScreen, ChipPicker, Toggle, confirm } from "@/components/admin/kit";
import { Sheet } from "@/components/catalog";
import { ProductImage } from "@/components/product";
import { Button, ErrorState, Field, IconButton, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { AdminCategory } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import {
  KIND_LABELS,
  MAX_DEPTH,
  childrenOf,
  pathOf,
  sectionChoices,
  subtreeIds,
} from "@/lib/categories";
import { plural } from "@/lib/format";
import { moveQuestion } from "@/lib/section-options";
import { useApi } from "@/lib/queries";
import type { CategoryKind } from "@/lib/types";
import type { IconName } from "@/components/ui";
import { colors, fonts, radius } from "@/theme";

const KINDS = Object.keys(KIND_LABELS) as CategoryKind[];

type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

/**
 * The catalog tree, as on the website: the sections are the tiles at the top of the home screen
 * (with their picture), the groups the chips on a section's page. A section decides which fields
 * its products have (perfumes: concentration, notes, olfactory group).
 */
export default function CategoriesAdminScreen() {
  return (
    <AdminScreen title="Разделы" area={null}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Categories />
      </KeyboardAvoidingView>
    </AdminScreen>
  );
}

function Categories() {
  const queryClient = useQueryClient();
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<CategoryKind>("cosmetics");
  const [msg, setMsg] = useState<string | null>(null);
  // «Новый раздел» opens from the header's «+»; the sections are folded until tapped.
  const [adding, setAdding] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const toggle = (id: number) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // The shop's tiles and the products' sections change with the tree.
  const run: Run = async (fn) => {
    setMsg(null);
    try {
      await fn();
      await queryClient.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          /^\/(admin\/)?(categories|products)/.test(q.queryKey[0]),
      });
      return true;
    } catch (e) {
      setMsg(errorText(e));
      return false;
    }
  };

  if (tree.error && !tree.data)
    return <ErrorState message={tree.error.message} onRetry={() => void tree.refetch()} />;
  if (!tree.data) return <Loader />;
  const all = tree.data;

  const sections = childrenOf(all, null).filter((c) => !hideEmpty || c.product_count > 0);

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <IconButton
              name={adding ? "close" : "add"}
              label={adding ? "Закрыть форму раздела" : "Новый раздел"}
              testID="category-add"
              onPress={() => setAdding(!adding)}
            />
          ),
        }}
      />
      {adding && (
        <View style={styles.card}>
          <Field
            label="Новый раздел"
            value={name}
            onChangeText={setName}
            placeholder="Например, Для мужчин"
            testID="category-new-name"
            autoFocus
          />
          <ChipPicker
            label="Тип"
            value={kind}
            options={KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
            onChange={(k) => k && setKind(k)}
          />
          <Button
            title="Добавить раздел"
            disabled={!name.trim()}
            onPress={() =>
              void run(() => api("/admin/categories", { body: { name: name.trim(), kind } })).then(
                (ok) => {
                  if (!ok) return;
                  setName("");
                  setAdding(false);
                },
              )
            }
          />
        </View>
      )}
      <Muted style={{ fontSize: 13, lineHeight: 18 }}>
        Разделы — плитки вверху главной (как в Kaspi) в этом порядке, группы — подборки на странице
        раздела. Раздел без товаров не показывается. Действия с разделом — под «…». Не больше трёх
        уровней: Макияж → Губы → Помада.
      </Muted>
      <Toggle
        label="Скрыть пустые"
        hint="Только разделы и группы, где есть товары"
        value={hideEmpty}
        onChange={setHideEmpty}
      />
      {msg && <Notice tone="error">{msg}</Notice>}
      {sections.map((section) => (
        <View key={section.id} style={styles.card}>
          <Node
            node={section}
            all={all}
            run={run}
            hideEmpty={hideEmpty}
            open={open.has(section.id)}
            onToggle={() => toggle(section.id)}
            onOpen={() => setOpen((was) => new Set(was).add(section.id))}
          />
        </View>
      ))}
    </ScrollView>
  );
}

function Node({
  node,
  all,
  run,
  hideEmpty,
  open,
  onToggle,
  onOpen,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  run: Run;
  hideEmpty: boolean;
  /** A section's groups are shown; groups below a section are always open. */
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const [mode, setMode] = useState<"view" | "edit" | "add" | "move">("view");
  const [menu, setMenu] = useState(false);
  const depth = pathOf(all, node.id).length;
  const allChildren = childrenOf(all, node.id);
  const children = allChildren.filter((c) => !hideEmpty || c.product_count > 0);
  const siblings = childrenOf(all, node.parent_id);
  const index = siblings.findIndex((c) => c.id === node.id);
  const empty = allChildren.length === 0 && node.product_count === 0;
  const shown = depth > 1 || open;

  const move = (direction: "up" | "down") =>
    run(() => api(`/admin/categories/${node.id}/move`, { body: {}, query: { direction } }));
  const remove = async () => {
    if (!(await confirm("Удалить?", `«${node.name}»`, "Удалить"))) return;
    await run(() => api(`/admin/categories/${node.id}`, { method: "DELETE" }));
  };
  const actions: { label: string; icon: IconName; onPress: () => void; danger?: boolean }[] = [
    ...(index > 0
      ? [{ label: "Выше", icon: "arrow-up" as const, onPress: () => void move("up") }]
      : []),
    ...(index < siblings.length - 1
      ? [{ label: "Ниже", icon: "arrow-down" as const, onPress: () => void move("down") }]
      : []),
    ...(depth < MAX_DEPTH
      ? [
          {
            label: depth === 1 ? "Добавить группу" : "Добавить вид",
            icon: "add" as const,
            onPress: () => setMode("add"),
          },
        ]
      : []),
    { label: "Изменить", icon: "create-outline", onPress: () => setMode("edit") },
    ...(node.product_count > 0
      ? [
          {
            label: "Перенести все товары в…",
            icon: "swap-horizontal" as const,
            onPress: () => setMode("move"),
          },
        ]
      : []),
    {
      label: empty ? "Удалить" : "Удалить (сначала перенесите товары и группы)",
      icon: "trash-outline",
      danger: true,
      onPress: () => {
        // The question waits for the sheet to close: iOS shows no alert over a closing modal.
        if (empty) setTimeout(() => void remove(), 400);
      },
    },
  ];

  return (
    <View style={{ gap: 6, marginLeft: depth > 1 ? 14 : 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {depth === 1 && (
          <Pressable
            onPress={onToggle}
            disabled={allChildren.length === 0}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`${node.name}: ${open ? "свернуть" : "развернуть"} группы`}
            accessibilityState={{ expanded: open, disabled: allChildren.length === 0 }}
          >
            <Ionicons
              name={open ? "chevron-down" : "chevron-forward"}
              size={18}
              color={allChildren.length ? colors.ink : colors.line}
            />
          </Pressable>
        )}
        {depth === 1 && (
          <ProductImage uri={node.image_url} seed={node.id} style={styles.thumb} iconSize={16} />
        )}
        <View style={{ flex: 1 }}>
          <Txt
            style={
              depth === 1
                ? { fontFamily: fonts.serifBold, fontSize: 20 }
                : { fontFamily: fonts.sansSemi, fontSize: 14 }
            }
          >
            {node.name}
          </Txt>
          <Pressable
            accessibilityRole="link"
            onPress={() =>
              router.push({ pathname: "/admin/products", params: { category_id: node.id } })
            }
          >
            <Muted style={{ fontSize: 12 }}>
              {depth === 1 ? `${KIND_LABELS[node.kind]} · ` : ""}
              {node.product_count} {plural(node.product_count, "товар", "товара", "товаров")}
              {depth === 1 && !open && allChildren.length > 0
                ? ` · ${allChildren.length} ${plural(allChildren.length, "группа", "группы", "групп")}`
                : ""}
            </Muted>
          </Pressable>
        </View>
        <IconButton
          name="ellipsis-horizontal"
          label={`${node.name}: действия`}
          onPress={() => setMenu(true)}
        />
      </View>
      <Sheet visible={menu} title={node.name} onClose={() => setMenu(false)}>
        <View style={{ gap: 4 }}>
          {actions.map((a) => (
            <Pressable
              key={a.label}
              accessibilityRole="button"
              disabled={a.danger && !empty}
              accessibilityState={{ disabled: a.danger && !empty }}
              onPress={() => {
                setMenu(false);
                a.onPress();
              }}
              style={({ pressed }) => [
                styles.menuRow,
                pressed && { backgroundColor: colors.goldSoft },
              ]}
            >
              <Ionicons
                name={a.icon}
                size={20}
                color={a.danger ? (empty ? colors.danger : colors.line) : colors.ink}
              />
              <Txt
                style={{
                  flex: 1,
                  color: a.danger ? (empty ? colors.danger : colors.muted) : colors.ink,
                }}
              >
                {a.label}
              </Txt>
            </Pressable>
          ))}
        </View>
      </Sheet>
      {mode === "add" && (
        <AddChild
          parent={node}
          run={run}
          onDone={(added) => {
            setMode("view");
            // The new group is shown: its section opens.
            if (added) onOpen();
          }}
        />
      )}
      {mode === "edit" && (
        <EditNode node={node} all={all} run={run} onDone={() => setMode("view")} />
      )}
      {mode === "move" && (
        <MoveProducts node={node} all={all} run={run} onDone={() => setMode("view")} />
      )}
      {shown &&
        children.map((c) => (
          <Node
            key={c.id}
            node={c}
            all={all}
            run={run}
            hideEmpty={hideEmpty}
            open
            onToggle={onToggle}
            onOpen={onOpen}
          />
        ))}
    </View>
  );
}

/**
 * «Перенести все товары в…»: the products of this node and of all its groups go to another node,
 * so the section can be emptied and deleted. Not into itself or its own groups.
 */
function MoveProducts({
  node,
  all,
  run,
  onDone,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  run: Run;
  onDone: () => void;
}) {
  const [target, setTarget] = useState<number | null>(null);
  const inside = subtreeIds(all, node.id);
  const targets = sectionChoices(all, { showAll: true }).options.filter((c) => !inside.has(c.id));
  const count = node.product_count;
  const what = `${count} ${plural(count, "товар", "товара", "товаров")}`;
  const go = async () => {
    const to = targets.find((c) => c.id === target);
    if (!to) return;
    const question = moveQuestion(all, {
      from: node.id,
      to: to.id,
      count,
      kindLabel: (k) => KIND_LABELS[k as CategoryKind] ?? k,
    });
    if (!(await confirm("Перенести товары?", question, "Перенести"))) return;
    const ok = await run(() =>
      api(`/admin/categories/${node.id}/move-products`, { body: { target_id: to.id } }),
    );
    if (ok) onDone();
  };
  return (
    <View style={styles.form}>
      <ChipPicker
        label={`Перенести ${what}${childrenOf(all, node.id).length ? " (с группами)" : ""} в`}
        value={target}
        options={targets.map((c) => ({ value: c.id, label: c.label, search: c.path }))}
        onChange={setTarget}
      />
      <View style={styles.actions}>
        <Button small title="Перенести" disabled={target === null} onPress={() => void go()} />
        <Button small kind="outline" title="Отмена" onPress={onDone} />
      </View>
    </View>
  );
}

function AddChild({
  parent,
  run,
  onDone,
}: {
  parent: AdminCategory;
  run: Run;
  onDone: (added: boolean) => void;
}) {
  const [name, setName] = useState("");
  return (
    <View style={styles.form}>
      <Field
        label={`Новая группа в «${parent.name}»`}
        value={name}
        onChangeText={setName}
        autoFocus
      />
      <View style={styles.actions}>
        <Button
          small
          title="Добавить"
          disabled={!name.trim()}
          onPress={() =>
            void run(() =>
              api("/admin/categories", { body: { name: name.trim(), parent_id: parent.id } }),
            ).then((ok) => ok && onDone(true))
          }
        />
        <Button small kind="outline" title="Отмена" onPress={() => onDone(false)} />
      </View>
    </View>
  );
}

function EditNode({
  node,
  all,
  run,
  onDone,
}: {
  node: AdminCategory;
  all: AdminCategory[];
  run: Run;
  onDone: () => void;
}) {
  const [name, setName] = useState(node.name);
  const [parent, setParent] = useState<number | null>(node.parent_id);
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

  const save = () => {
    const body: Record<string, unknown> = { name: name.trim() };
    if (parent !== node.parent_id) body.parent_id = parent;
    if (parent === null && kind !== node.kind) body.kind = kind;
    if (image !== node.image_url) body.image_url = image;
    void run(() => api(`/admin/categories/${node.id}`, { method: "PATCH", body })).then(
      (ok) => ok && onDone(),
    );
  };

  return (
    <View style={styles.form}>
      <Field label="Название" value={name} onChangeText={setName} />
      <ChipPicker
        label="Где"
        value={parent}
        allowNone="Отдельный раздел"
        options={targets.map((c) => ({
          value: c.id,
          label: pathOf(all, c.id)
            .map((p) => p.name)
            .join(" / "),
        }))}
        onChange={setParent}
      />
      {parent === null && (
        <>
          <ChipPicker
            label="Тип"
            value={kind}
            options={KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] }))}
            onChange={(k) => k && setKind(k)}
          />
          <ImageUpload
            value={image}
            seed={node.id}
            onChange={setImage}
            previewStyle={{ width: 96, height: 96 }}
            hint="Картинка плитки на главной: квадрат, предмет на белом фоне."
          />
        </>
      )}
      <View style={styles.actions}>
        <Button small title="Сохранить" disabled={!name.trim()} onPress={save} />
        <Button small kind="outline" title="Отмена" onPress={onDone} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 12,
    gap: 10,
  },
  thumb: { width: 44, height: 44, borderRadius: radius.sm, overflow: "hidden" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
  },
  form: {
    gap: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
});
