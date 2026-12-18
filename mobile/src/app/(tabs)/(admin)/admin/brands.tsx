import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { ImageUpload } from "@/components/admin/image-upload";
import { AdminScreen, ChipPicker, Pill, SearchBox, Toggle, confirm } from "@/components/admin/kit";
import { ProductImage } from "@/components/product";
import { Button, Chip, ErrorState, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import { api, errorText } from "@/lib/api";
import { plural } from "@/lib/format";
import { useApi } from "@/lib/queries";
import type { Brand } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

type Show = "all" | "top" | "no_logo" | "empty";

const SHOWS: { value: Show; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "top", label: "Топ" },
  { value: "no_logo", label: "Без логотипа" },
  { value: "empty", label: "Пустые" },
];

function shown(b: Brand, show: Show): boolean {
  if (show === "top") return b.is_top;
  if (show === "no_logo") return !b.logo_url;
  if (show === "empty") return b.product_count === 0;
  return true;
}

export default function BrandsAdminScreen() {
  return (
    <AdminScreen title="Бренды" area={null}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Brands />
      </KeyboardAvoidingView>
    </AdminScreen>
  );
}

function Brands() {
  const queryClient = useQueryClient();
  const brands = useApi<Brand[]>("/admin/brands");
  const [name, setName] = useState("");
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState<Show>("all");
  // «По числу товаров», as on the site.
  const [byCount, setByCount] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The storefront's brand lists and the products' brand names change with them.
  const reload = () =>
    queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" && /^\/(admin\/)?(brands|products)/.test(q.queryKey[0]),
    });

  const create = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api("/admin/brands", { body: { name: name.trim() } });
      setName("");
      await reload();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (brands.error && !brands.data)
    return <ErrorState message={brands.error.message} onRetry={() => void brands.refetch()} />;
  if (!brands.data) return <Loader />;
  const list = brands.data
    .filter((b) => b.name.toLowerCase().includes(filter.toLowerCase()) && shown(b, show))
    .sort(
      (a, b) =>
        (byCount ? b.product_count - a.product_count : 0) || a.name.localeCompare(b.name, "ru"),
    );

  return (
    <FlatList
      data={list}
      keyExtractor={(b) => String(b.id)}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 40 }}
      ListHeaderComponent={
        <View style={{ gap: 10, marginBottom: 8 }}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
            <Field
              label="Новый бренд"
              value={name}
              onChangeText={setName}
              style={{ flex: 1 }}
              testID="brand-new-name"
              onSubmitEditing={() => name.trim() && void create()}
            />
            <Button
              title="Добавить"
              testID="brand-add"
              loading={busy}
              disabled={!name.trim()}
              onPress={() => void create()}
            />
          </View>
          {msg && <Notice tone="error">{msg}</Notice>}
          <SearchBox
            value={filter}
            onChange={setFilter}
            placeholder={`Фильтр · ${brands.data.length}`}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {SHOWS.map((o) => (
              <Chip
                key={o.value}
                label={
                  o.value === "all"
                    ? o.label
                    : `${o.label} · ${brands.data.filter((b) => shown(b, o.value)).length}`
                }
                active={show === o.value}
                onPress={() => setShow(o.value)}
              />
            ))}
            <Chip label="По числу товаров" active={byCount} onPress={() => setByCount(!byCount)} />
          </View>
        </View>
      }
      ListEmptyComponent={<Muted style={{ textAlign: "center" }}>Ничего не нашлось</Muted>}
      renderItem={({ item }) => (
        <BrandRow
          brand={item}
          all={brands.data ?? []}
          open={open === item.id}
          onToggle={() => setOpen(open === item.id ? null : item.id)}
          onChanged={reload}
        />
      )}
    />
  );
}

function BrandRow({
  brand,
  all,
  open,
  onToggle,
  onChanged,
}: {
  brand: Brand;
  all: Brand[];
  open: boolean;
  onToggle: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const [name, setName] = useState(brand.name);
  const [logo, setLogo] = useState(brand.logo_url);
  const [top, setTop] = useState(brand.is_top);
  const [description, setDescription] = useState(brand.description ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [merging, setMerging] = useState(false);
  const [into, setInto] = useState<number | null>(null);

  const run = async (fn: () => Promise<unknown>, okText?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await onChanged();
      if (okText) setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm("Удалить бренд?", brand.name, "Удалить"))) return;
    await run(() => api(`/admin/brands/${brand.id}`, { method: "DELETE" }));
  };

  /** «Объединить с…»: the products go to the other brand, this one is deleted. */
  const merge = async () => {
    const target = all.find((b) => b.id === into);
    if (!target) return;
    if (
      !(await confirm(
        `Объединить с «${target.name}»?`,
        `Товары «${brand.name}» (${brand.product_count}) перейдут в «${target.name}», бренд «${brand.name}» удалится.`,
        "Объединить",
      ))
    )
      return;
    await run(() => api(`/admin/brands/${brand.id}/merge`, { body: { into_id: target.id } }));
  };

  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        testID={`brand-${brand.id}`}
        onPress={onToggle}
        style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
      >
        <ProductImage uri={brand.logo_url} seed={brand.id} style={styles.logo} iconSize={16} />
        <View style={{ flex: 1 }}>
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 15 }}>{brand.name}</Txt>
          <Muted style={{ fontSize: 12 }}>
            {brand.product_count} {plural(brand.product_count, "товар", "товара", "товаров")}
          </Muted>
        </View>
        {brand.is_top && <Pill tone="gold" label="на главной" />}
        <Muted>{open ? "▲" : "▼"}</Muted>
      </Pressable>
      {open && (
        <View style={{ gap: 10, marginTop: 10 }}>
          <Field label="Название" value={name} onChangeText={setName} />
          <ImageUpload
            kind="original"
            value={logo}
            seed={brand.id}
            onChange={setLogo}
            previewStyle={{ width: 96, height: 96 }}
            hint="Логотип для страницы брендов."
          />
          <Toggle
            label="На главной"
            hint="В строке «Бренды» на главной и в «Ниша и люкс». Дорогие дома отмечаются сами"
            value={top}
            onChange={setTop}
          />
          <Field label="Описание" value={description} onChangeText={setDescription} multiline />
          {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              title="Сохранить"
              style={{ flex: 1 }}
              loading={busy}
              disabled={!name.trim()}
              onPress={() =>
                void run(
                  () =>
                    api(`/admin/brands/${brand.id}`, {
                      method: "PATCH",
                      body: {
                        name: name.trim(),
                        logo_url: logo,
                        is_top: top,
                        description: description.trim() || null,
                      },
                    }),
                  "Сохранено",
                )
              }
            />
            <Button
              kind="danger"
              title="Удалить"
              disabled={busy || brand.product_count > 0}
              onPress={() => void remove()}
            />
          </View>
          {brand.product_count > 0 && (
            <Muted style={{ fontSize: 12 }}>
              Бренд с товарами удалить нельзя: перенесите их («Объединить с…») или удалите.
            </Muted>
          )}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              small
              kind="outline"
              icon="pricetags-outline"
              title="Товары бренда"
              style={{ flex: 1 }}
              onPress={() =>
                router.push({ pathname: "/admin/products", params: { brand_id: brand.id } })
              }
            />
            <Button
              small
              kind="outline"
              icon="git-merge-outline"
              title="Объединить с…"
              style={{ flex: 1 }}
              onPress={() => setMerging(!merging)}
            />
          </View>
          {merging && (
            <View style={{ gap: 8 }}>
              <ChipPicker
                label="Перенести товары в бренд"
                value={into}
                options={all
                  .filter((b) => b.id !== brand.id)
                  .map((b) => ({ value: b.id, label: `${b.name} · ${b.product_count}` }))}
                onChange={setInto}
              />
              <Button
                title="Объединить"
                loading={busy}
                disabled={into === null}
                onPress={() => void merge()}
              />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
  logo: { width: 44, height: 44, borderRadius: radius.sm, overflow: "hidden" },
});
