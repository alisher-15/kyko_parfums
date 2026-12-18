import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { AdminScreen, ChipPicker, Toggle, confirm } from "@/components/admin/kit";
import { Button, Field, Muted, Notice, Txt } from "@/components/ui";
import type { AdminCategory, DecantBulkResult, DecantBulkRow } from "@/lib/admin-types";
import { useMultiplier } from "@/lib/admin-prefs";
import { api, errorText } from "@/lib/api";
import { fullName } from "@/lib/categories";
import { DECANT_BULK_CHUNK, chunks, parseNumber } from "@/lib/decant-prices";
import { tenge } from "@/lib/format";
import { useApi } from "@/lib/queries";
import type { Brand } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

export default function DecantPricesScreen() {
  return (
    <AdminScreen title="Цены распивов" area={null}>
      <DecantPrices />
    </AdminScreen>
  );
}

/**
 * Decant prices of many perfumes at once (POST /admin/products/decant-prices): each from its
 * largest priced bottle (retail ÷ ml × the multiplier, rounded up like the shop's prices).
 * «Проверить» shows what would be set; the ticked products get their prices. The site's page
 * (/admin/products/decants) is the same, with a table.
 */
function DecantPrices() {
  const brands = useApi<Brand[]>("/admin/brands");
  const tree = useApi<AdminCategory[]>("/admin/categories");
  const multiplier = useMultiplier();
  const [brandId, setBrandId] = useState<number | null>(null);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [onlyEmpty, setOnlyEmpty] = useState(true);
  const [show, setShow] = useState(true);
  const [preview, setPreview] = useState<DecantBulkResult | null>(null);
  // The multiplier the preview was made with: «Поставить цены» sends exactly it.
  const [previewMult, setPreviewMult] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mult = parseNumber(multiplier.text);

  const check = async () => {
    if (!(mult > 0)) return;
    multiplier.remember(mult);
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<DecantBulkResult>("/admin/products/decant-prices", {
        body: {
          multiplier: mult,
          brand_id: brandId,
          category_id: categoryId,
          only_empty: onlyEmpty,
          dry_run: true,
        },
      });
      setPreview(r);
      setPreviewMult(mult);
      setSelected(new Set(r.rows.filter((row) => !row.problem).map((row) => row.product_id)));
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!preview || previewMult === null || !selected.size) return;
    const what =
      `Множитель ${previewMult}, товаров: ${selected.size}` +
      (show ? ", распивы будут показаны на сайте" : "");
    if (!(await confirm("Поставить цены распивов?", what, "Поставить"))) return;
    setBusy(true);
    setMsg(null);
    let ready = 0;
    let changed = 0;
    try {
      // The server takes up to DECANT_BULK_CHUNK products a request: a bigger choice goes in parts.
      let shown = true;
      for (const part of chunks([...selected], DECANT_BULK_CHUNK)) {
        const r = await api<DecantBulkResult>("/admin/products/decant-prices", {
          body: { multiplier: previewMult, product_ids: part, show, dry_run: false },
        });
        ready += r.ready;
        changed += r.changed;
        shown = r.show_decants;
      }
      setMsg({
        ok: true,
        text:
          `Готово: товаров ${ready}, распивов изменено ${changed}.` +
          (shown
            ? ""
            : " Распивы выключены в «Настройках → Цены и распивы»: покупатели их пока не видят."),
      });
      setPreview(null);
      setPreviewMult(null);
      setSelected(new Set());
    } catch (e) {
      const text = errorText(e);
      setMsg({
        ok: false,
        text: ready ? `Часть цен поставлена (товаров ${ready}), дальше ошибка: ${text}` : text,
      });
    } finally {
      setBusy(false);
    }
  };

  const readyIds = preview?.rows.filter((row) => !row.problem).map((row) => row.product_id) ?? [];
  const allTicked = readyIds.length > 0 && readyIds.every((id) => selected.has(id));
  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const form = (
    <View style={{ gap: 12, paddingBottom: 8 }}>
      <Muted style={{ fontSize: 13 }}>
        Цена распива = розница самого большого флакона на сайте ÷ его мл × множитель (₸ за мл — до
        целого вверх), вверх до 10 ₸ (от 5 000 ₸ — до 100 ₸).
      </Muted>
      {brands.data && (
        <ChipPicker
          label="Бренд"
          value={brandId}
          allowNone="Все бренды"
          options={brands.data.map((b) => ({ value: b.id, label: b.name }))}
          onChange={setBrandId}
        />
      )}
      {tree.data && (
        <ChipPicker
          label="Раздел"
          value={categoryId}
          allowNone="Все разделы"
          options={tree.data
            .filter((c) => c.kind === "perfume")
            .map((c) => ({ value: c.id, label: fullName(tree.data ?? [], c.id) }))}
          onChange={setCategoryId}
        />
      )}
      <Field
        label="Множитель"
        value={multiplier.text}
        onChangeText={(text) => {
          multiplier.setText(text);
          // A preview made with another multiplier is no longer what would be written.
          setPreview(null);
          setPreviewMult(null);
          setSelected(new Set());
        }}
        keyboardType="decimal-pad"
      />
      <Toggle label="Только без цен распивов" value={onlyEmpty} onChange={setOnlyEmpty} />
      <Button
        title="Проверить"
        kind="outline"
        loading={busy && !preview}
        disabled={!(mult > 0)}
        onPress={() => void check()}
      />
      {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
      {preview && (
        <>
          <Txt style={{ fontFamily: fonts.sansBold }}>
            Найдено: {preview.rows.length} · можно поставить: {preview.ready}
          </Txt>
          {!preview.show_decants && (
            <Notice tone="warn">
              Распивы выключены в «Настройках → Цены и распивы»: цены поставятся, но покупатели их
              не увидят.
            </Notice>
          )}
        </>
      )}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={preview?.rows ?? []}
        keyExtractor={(r) => String(r.product_id)}
        contentContainerStyle={{ padding: 16, gap: 8 }}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={form}
        renderItem={({ item }) => (
          <PreviewRow
            row={item}
            picked={selected.has(item.product_id)}
            onPick={() => toggle(item.product_id)}
          />
        )}
      />
      {preview && preview.ready > 0 && (
        <View style={styles.footer}>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              small
              kind="ghost"
              title="Отметить все"
              disabled={allTicked}
              onPress={() => setSelected(new Set(readyIds))}
            />
            <Button
              small
              kind="ghost"
              title="Снять все"
              disabled={!selected.size}
              onPress={() => setSelected(new Set())}
            />
          </View>
          <Toggle label="Сразу показывать на сайте" value={show} onChange={setShow} />
          <Button
            title={`Поставить цены (${selected.size})`}
            loading={busy}
            disabled={!selected.size}
            onPress={() => void apply()}
          />
        </View>
      )}
    </View>
  );
}

function PreviewRow({
  row,
  picked,
  onPick,
}: {
  row: DecantBulkRow;
  picked: boolean;
  onPick: () => void;
}) {
  const ok = !row.problem;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: picked, disabled: !ok }}
      disabled={!ok}
      onPress={onPick}
      style={[styles.row, picked && { borderColor: colors.gold }]}
    >
      <Ionicons
        name={!ok ? "remove-circle-outline" : picked ? "checkmark-circle" : "ellipse-outline"}
        size={22}
        color={!ok ? colors.faint : picked ? colors.goldDark : colors.faint}
      />
      <View style={{ flex: 1, gap: 2 }}>
        <Muted style={{ fontSize: 11 }}>{row.brand}</Muted>
        <Txt style={{ fontFamily: fonts.sansSemi }}>{row.name}</Txt>
        {ok ? (
          <>
            <Muted style={{ fontSize: 12 }}>
              {row.bottle_ml} мл за {tenge(row.bottle_price ?? 0)} → {tenge(row.per_ml ?? 0)} за мл
            </Muted>
            <Txt style={{ fontSize: 13 }}>
              {row.decants
                .map(
                  (d) =>
                    `${d.volume_ml} мл: ${d.price === null ? "—" : tenge(d.price)}` +
                    (d.current > 0 && d.current !== d.price ? ` (было ${tenge(d.current)})` : ""),
                )
                .join(" · ")}
            </Txt>
          </>
        ) : (
          <Muted style={{ fontSize: 12, color: colors.warn }}>{row.problem}</Muted>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
  },
  footer: {
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
});
