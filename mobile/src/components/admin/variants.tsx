import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { ImageUpload } from "@/components/admin/image-upload";
import { Block, Pill, Toggle, confirm, moneyText, parseMoney } from "@/components/admin/kit";
import { ScanField, type ScanResult } from "@/components/admin/scan";
import { Button, Field, Muted, Notice, Txt } from "@/components/ui";
import type {
  AdminVariant,
  DecantPricesResult,
  PricingSettings,
  Supplier,
  VariantSupplierPrice,
} from "@/lib/admin-types";
import type { CategoryKind } from "@/lib/types";
import { useMultiplier, useTesterDiscount } from "@/lib/admin-prefs";
import { api, errorText } from "@/lib/api";
import {
  bottleFor,
  decantPrice,
  hasTester,
  parseNumber,
  suggestedPerMl,
  testerPrice,
} from "@/lib/decant-prices";
import { dayMonth, isEmptyDecant, tenge, volumeLabel } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { colors, fonts, radius } from "@/theme";

type Row = {
  volume_ml: string;
  option: string;
  is_tester: boolean;
  is_decant: boolean;
  sku: string;
  stock: string;
  retail_price: string;
  wholesale_price: string;
  bulk_price: string;
  cost_price: string;
  photo_url: string | null;
  is_active: boolean;
};

const EMPTY: Row = {
  volume_ml: "",
  option: "",
  is_tester: false,
  is_decant: false,
  sku: "",
  stock: "0",
  retail_price: "",
  wholesale_price: "",
  bulk_price: "",
  cost_price: "",
  photo_url: null,
  is_active: true,
};

function toRow(v: AdminVariant): Row {
  return {
    volume_ml: v.volume_ml === null ? "" : String(v.volume_ml),
    option: v.option ?? "",
    is_tester: v.is_tester,
    is_decant: v.is_decant ?? false,
    sku: v.sku ?? "",
    stock: String(v.stock),
    retail_price: moneyText(v.retail_price),
    wholesale_price: moneyText(v.wholesale_price),
    bulk_price: moneyText(v.bulk_price),
    cost_price: moneyText(v.cost_price),
    photo_url: v.photo_url,
    is_active: v.is_active,
  };
}

function toBody(r: Row) {
  return {
    volume_ml: r.volume_ml.trim() === "" ? null : Number(r.volume_ml),
    option: r.option.trim(),
    is_tester: r.is_tester,
    is_decant: r.is_decant,
    sku: r.sku.trim() || null,
    stock: Number(r.stock || 0),
    retail_price: parseMoney(r.retail_price),
    wholesale_price: parseMoney(r.wholesale_price),
    bulk_price: parseMoney(r.bulk_price),
    cost_price: parseMoney(r.cost_price),
    photo_url: r.photo_url,
    is_active: r.is_active,
  };
}

/**
 * A saved volume sends only the fields the owner changed (against `base`, what the server had when
 * the card was last in step with it), so a price set meanwhile by «Цены распивов» or a price list
 * is never written back from a stale card. Its stock goes only when the owner changed it, with the
 * stock the form was opened with: an order placed meanwhile keeps its deduction (the server
 * answers 409 instead of overwriting it), and a volume in the minus can be repriced.
 */
function editBody(r: Row, base: Row, openedStock: number, stockNote: string) {
  const { stock, ...rest } = toBody(r);
  const old: Record<string, unknown> = toBody(base);
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (JSON.stringify(value) !== JSON.stringify(old[key])) body[key] = value;
  }
  if (stock === openedStock) return body;
  return { ...body, stock, stock_expected: openedStock, stock_note: stockNote || null };
}

const STALE_QUESTION =
  "Цены этого объёма уже изменились на сервере (например, «Цены распивов» или прайс), а здесь остались ваши правки. Записать ваши значения поверх?";

/** Which fields a variant has, by the product's kind (the server checks the same). Perfumes: a
 * volume, testers. Cosmetics: a volume and/or an option («02», «10 г»), testers. Accessories: an
 * option («Чёрная»), no volume, no testers. */
function fieldsOf(kind: CategoryKind) {
  return {
    volume: kind !== "accessories",
    volumeRequired: kind === "perfume",
    option: kind !== "perfume",
    tester: kind !== "accessories",
    decant: kind === "perfume",
  };
}

/** What deleting a volume does, said truthfully: one with stock or history is refused (409). */
const DELETE_NOTE =
  "Удалить можно только вариант без остатка и без истории (продаж, приёмок, пересчётов, " +
  "движений склада); такой вариант скрывают переключателем «Показывать на сайте».";

const percent = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

/** «Наценка: розница 60% · опт 30% · кр. опт 20%»: what the volume remembers on saving. */
function markupText(r: Row): string | null {
  const cost = parseMoney(r.cost_price);
  if (!cost || cost <= 0) return null;
  const parts = (
    [
      ["розница", r.retail_price],
      ["опт", r.wholesale_price],
      ["кр. опт", r.bulk_price],
    ] as const
  ).flatMap(([label, value]) => {
    const price = parseMoney(value);
    return price && price > 0 ? [`${label} ${percent.format((price / cost - 1) * 100)}%`] : [];
  });
  return parts.length ? `Наценка: ${parts.join(" · ")}` : null;
}

/** Every supplier's price of the volume, «—» where a supplier has none; the lowest is green. */
function SupplierCosts({
  suppliers,
  prices,
}: {
  suppliers: Supplier[];
  prices: VariantSupplierPrice[];
}) {
  if (!suppliers.length) return null;
  const lowest = Math.min(...prices.map((p) => p.price));
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.label}>Цены поставщиков</Text>
      {suppliers.map((s) => {
        const p = prices.find((x) => x.supplier_id === s.id);
        return (
          <Txt key={s.id} style={{ fontSize: 13 }}>
            <Text style={{ color: colors.muted }}>{s.name}: </Text>
            {p ? (
              <>
                <Text
                  style={[
                    { fontFamily: fonts.sansBold },
                    prices.length > 1 && p.price === lowest && { color: colors.ok },
                  ]}
                >
                  {tenge(p.price)}
                </Text>
                <Text style={{ color: colors.muted }}>
                  {" "}
                  · прайс от {dayMonth(p.updated_at.slice(0, 10))}
                  {!p.latest ? " (нет в последнем прайсе)" : ""}
                </Text>
              </>
            ) : (
              <Text style={{ color: colors.muted }}>—</Text>
            )}
          </Txt>
        );
      })}
    </View>
  );
}

/** Barcodes of one volume: remove with ×, add by scanning or typing. */
function Barcodes({
  variantId,
  codes,
  onChanged,
}: {
  variantId: number;
  codes: string[];
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const path = (code: string) =>
    `/admin/variants/${variantId}/barcodes/${encodeURIComponent(code)}`;

  const add = async (code: string): Promise<ScanResult> => {
    await api(`/admin/variants/${variantId}/barcodes`, { body: { code } });
    onChanged();
    return {
      ok: true,
      title: `Штрихкод ${code} добавлен`,
      undo: async () => {
        await api(path(code), { method: "DELETE" });
        onChanged();
      },
    };
  };

  const remove = async (code: string) => {
    if (
      !(await confirm(
        "Удалить штрихкод?",
        `${code}: сканер перестанет находить по нему этот товар.`,
        "Удалить",
      ))
    )
      return;
    setError(null);
    try {
      await api(path(code), { method: "DELETE" });
      onChanged();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>Штрихкоды</Text>
      {codes.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {codes.map((code) => (
            <View key={code} style={styles.code}>
              <Text style={styles.codeText}>{code}</Text>
              <Pressable
                accessibilityLabel={`Удалить штрихкод ${code}`}
                hitSlop={8}
                onPress={() => void remove(code)}
              >
                <Ionicons name="close" size={14} color={colors.muted} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <ScanField single onScan={add} placeholder="Отсканируйте или введите штрихкод" />
      {error && <Notice tone="error">{error}</Notice>}
    </View>
  );
}

/**
 * Why customers don't see a saved decant (the shop's switch, the row's tick and a price), or null
 * when they do. `shown` is the switch «Показывать распивы» in the settings (undefined while it
 * loads).
 */
function decantHint(r: Row, shown: boolean | undefined): string | null {
  if (!r.is_decant) return null;
  const price = Number(r.retail_price.replace(",", "."));
  if (!r.is_active) return "Покупателям не виден: не отмечено «Показывать на сайте».";
  if (!(price > 0)) return "Покупателям не виден: не задана цена.";
  if (shown === false)
    return "Покупателям не виден: выключен общий переключатель «Показывать распивы» (Настройки → Цены и распивы).";
  return null;
}

/** «Сохранить всё (N)»: each edited volume (and the product's form) puts its save here. */
export type RegisterSave = (key: string, save: (() => Promise<void>) | null) => void;

/**
 * Volumes of a product: each has its own stock and three price levels. A tester is a volume of
 * its own («Тестер»): its prices, stock and barcodes are separate from the bottle's. Each volume
 * is one line («100 мл · 45 000 ₸ · 3 шт.») that opens its form on a tap; an edited one stays
 * edited while closed and is saved by its own «Сохранить» or by the screen's «Сохранить всё».
 */
export function VariantsEditor({
  productId,
  kind = "perfume",
  variants,
  onChanged,
  register,
}: {
  productId: number;
  kind?: CategoryKind;
  variants: AdminVariant[];
  onChanged: () => void;
  register?: RegisterSave;
}) {
  const { data: suppliers } = useApi<Supplier[]>("/admin/suppliers");
  const { data: pricing } = useApi<PricingSettings>(
    variants.some((v) => v.is_decant) ? "/admin/settings/pricing" : null,
  );
  const { data: supplierPrices } = useApi<VariantSupplierPrice[]>(
    `/admin/products/${productId}/supplier-prices`,
  );
  const fields = fieldsOf(kind);
  const decants = variants.filter((v) => v.is_decant);
  return (
    <Block title={kind === "perfume" ? "Объёмы, цены и остатки" : "Варианты, цены и остатки"}>
      <Muted style={{ fontSize: 12 }}>
        Нажмите на объём, чтобы изменить его. Пустая оптовая / крупнооптовая цена = берётся цена
        уровнем выше.
      </Muted>
      {variants.map((v) => (
        <VariantCard
          // By id only: an edited card keeps its edits when the product refetches (it merges the
          // server's new values into the fields the owner didn't touch).
          key={v.id}
          kind={kind}
          initial={toRow(v)}
          seed={v.id}
          decantsShown={pricing?.show_decants}
          title={volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant) || "Вариант"}
          emptyDecant={isEmptyDecant(v)}
          register={register ? (save) => register(`variant-${v.id}`, save) : undefined}
          tester={
            fields.tester &&
            !v.is_tester &&
            !v.is_decant &&
            v.volume_ml &&
            !hasTester(variants, v) ? (
              <AddTester productId={productId} bottle={v} onCreated={onChanged} />
            ) : undefined
          }
          extra={
            <>
              <SupplierCosts
                suppliers={suppliers ?? []}
                prices={(supplierPrices ?? []).filter((p) => p.variant_id === v.id)}
              />
              <Barcodes variantId={v.id} codes={v.barcodes} onChanged={onChanged} />
            </>
          }
          onSave={async (row, base, stockNote, openedStock) => {
            const saved = await api<AdminVariant>(`/admin/variants/${v.id}`, {
              method: "PATCH",
              body: editBody(row, base, Number(openedStock || 0), stockNote),
            });
            onChanged();
            return saved;
          }}
          onDelete={async () => {
            const label = volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant);
            if (
              !(await confirm(
                `Удалить ${label ? `«${label}»` : "вариант"}?`,
                DELETE_NOTE,
                "Удалить",
              ))
            )
              return;
            await api(`/admin/variants/${v.id}`, { method: "DELETE" });
            onChanged();
          }}
        />
      ))}
      {fields.decant && decants.length > 0 && (
        <DecantPrices
          productId={productId}
          variants={variants}
          shown={pricing?.show_decants}
          onSaved={onChanged}
        />
      )}
      <VariantCard
        key="new"
        kind={kind}
        initial={EMPTY}
        seed={0}
        title={kind === "perfume" ? "Добавить объём" : "Добавить вариант"}
        isNew
        onSave={async (row) => {
          await api(`/admin/products/${productId}/variants`, { body: toBody(row) });
          onChanged();
        }}
      />
    </Block>
  );
}

/**
 * «Цены распивов»: «₸ за мл» (suggested from the largest priced bottle × the multiplier the owner
 * last used on this phone, 1.5 at first), the 3 / 5 / 10 ml prices rounded like the shop's, and
 * one «Сохранить и показать» that prices the decants and shows them (POST
 * /admin/products/{id}/decant-prices). The site's card has the same block.
 */
function DecantPrices({
  productId,
  variants,
  shown,
  onSaved,
}: {
  productId: number;
  variants: AdminVariant[];
  shown: boolean | undefined;
  onSaved: () => void;
}) {
  const bottle = bottleFor(variants);
  const multiplier = useMultiplier();
  const [perMl, setPerMl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const mult = parseNumber(multiplier.text);
  const suggestion = suggestedPerMl(bottle, mult);
  // Until the owner types «₸ за мл», it follows the suggestion.
  const shownPerMl = perMl ?? (suggestion === null ? "" : String(suggestion));
  const price = parseNumber(shownPerMl);
  const sizes = [
    ...new Set(variants.filter((v) => v.is_decant && v.volume_ml).map((v) => v.volume_ml ?? 0)),
  ].sort((a, b) => a - b);
  const prices = price > 0 ? sizes.map((ml) => [ml, decantPrice(price, ml)] as const) : [];

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (perMl === null && mult > 0) multiplier.remember(mult);
      const r = await api<DecantPricesResult>(`/admin/products/${productId}/decant-prices`, {
        body: { prices: Object.fromEntries(prices.map(([ml, p]) => [String(ml), p])), show: true },
      });
      setMsg({
        ok: true,
        text:
          `Цены распивов сохранены (${r.changed}).` +
          (r.show_decants
            ? ""
            : " Распивы выключены в «Настройках → Цены и распивы»: покупатели их пока не видят."),
      });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.cream }]}>
      <Txt style={{ fontFamily: fonts.sansBold, fontSize: 15 }}>Цены распивов</Txt>
      <View style={styles.grid}>
        <Field
          label="₸ за мл"
          value={shownPerMl}
          onChangeText={setPerMl}
          keyboardType="numeric"
          style={styles.half}
        />
        <Field
          label="Множитель"
          value={multiplier.text}
          onChangeText={(t) => {
            multiplier.setText(t);
            setPerMl(null);
          }}
          keyboardType="decimal-pad"
          style={styles.half}
        />
      </View>
      {prices.length > 0 && (
        <Txt style={{ fontSize: 14 }}>
          {prices.map(([ml, p]) => `${ml} мл: ${tenge(p)}`).join(" · ")}
        </Txt>
      )}
      <Muted style={{ fontSize: 12 }}>
        {bottle
          ? `Подсказка: ${bottle.volume_ml} мл за ${tenge(bottle.retail_price)} = ${tenge(
              Math.round(bottle.retail_price / (bottle.volume_ml ?? 1)),
            )} за мл × множитель. Цены округляются вверх: до 10 ₸, от 5 000 ₸ — до 100 ₸.`
          : "У товара нет флакона с ценой на сайте: впишите цену за мл сами."}
        {shown === false ? " Распивы сейчас выключены в «Настройках → Цены и распивы»." : ""}
      </Muted>
      {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
      <Button
        title="Сохранить и показать"
        loading={busy}
        disabled={prices.length === 0}
        onPress={() => void save()}
      />
    </View>
  );
}

/**
 * «+ Тестер» of a bottle: the same volume, its prices less a discount (10 % at first, then the
 * last one used on this phone). No cost: a tester has its own line in the supplier's price list,
 * and the next one sets it. Hidden from customers until the owner switches it on.
 */
function AddTester({
  productId,
  bottle,
  onCreated,
}: {
  productId: number;
  bottle: AdminVariant;
  onCreated: () => void;
}) {
  const discount = useTesterDiscount();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pct = parseNumber(discount.text);
  const ok = pct >= 0 && pct < 100;
  const retail = ok ? testerPrice(bottle.retail_price, pct) : null;
  const wholesale = ok ? testerPrice(bottle.wholesale_price, pct) : null;
  const bulk = ok ? testerPrice(bottle.bulk_price, pct) : null;

  if (!open)
    return <Button small kind="outline" icon="add" title="Тестер" onPress={() => setOpen(true)} />;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      discount.remember(pct);
      await api(`/admin/products/${productId}/variants`, {
        body: {
          volume_ml: bottle.volume_ml,
          option: bottle.option ?? "",
          is_tester: true,
          retail_price: retail,
          wholesale_price: wholesale,
          bulk_price: bulk,
          stock: 0,
          is_active: shown,
        },
      });
      setOpen(false);
      onCreated();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      <Field
        label="Скидка тестера, %"
        value={discount.text}
        onChangeText={discount.setText}
        keyboardType="decimal-pad"
      />
      <Txt style={{ fontSize: 13 }}>
        Тестер {volumeLabel(bottle.volume_ml, false, bottle.option)}: {tenge(retail)} / опт{" "}
        {tenge(wholesale)} / кр. опт {tenge(bulk)}
      </Txt>
      <Toggle label="Сразу показывать на сайте" value={shown} onChange={setShown} />
      <Muted style={{ fontSize: 12 }}>
        Себестоимость тестера придёт со следующим прайсом поставщика. Без отметки тестер скрыт от
        покупателей.
      </Muted>
      {error && <Notice tone="error">{error}</Notice>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          title="Создать тестер"
          style={{ flex: 1 }}
          loading={busy}
          disabled={!ok || !retail}
          onPress={() => void create()}
        />
        <Button kind="outline" title="Отмена" disabled={busy} onPress={() => setOpen(false)} />
      </View>
    </View>
  );
}

function VariantCard({
  kind,
  initial,
  seed,
  title,
  isNew = false,
  extra,
  tester,
  emptyDecant = false,
  register,
  decantsShown,
  onSave,
  onDelete,
}: {
  decantsShown?: boolean;
  initial: Row;
  seed: number;
  kind: CategoryKind;
  title: string;
  isNew?: boolean;
  extra?: ReactNode;
  /** «+ Тестер» of a bottle that has none. */
  tester?: ReactNode;
  /** A hidden decant without a price: its line says «не заполнен». */
  emptyDecant?: boolean;
  /** «Сохранить всё (N)» of the screen: an edited volume puts its save there. */
  register?: (save: (() => Promise<void>) | null) => void;
  onSave: (
    row: Row,
    base: Row,
    stockNote: string,
    openedStock: string,
  ) => Promise<AdminVariant | void>;
  onDelete?: () => Promise<void>;
}) {
  const [row, setRow] = useState<Row>(initial);
  const fields = fieldsOf(kind);
  // The stock the field was last in step with the server at. While the owner hasn't touched the
  // field, it follows the server (an order or a receipt moved the stock after a reload).
  const [opened, setOpened] = useState(initial.stock);
  // What the server had when the card was last in step with it. Field by field: what the owner
  // didn't touch takes the server's new value (a refetch, «Цены распивов»); a field they edited
  // that the server also changed keeps their edit and the card warns (`stale`) before saving.
  const [synced, setSynced] = useState(initial);
  const [stale, setStale] = useState(false);
  if (JSON.stringify(initial) !== JSON.stringify(synced)) {
    const merged = { ...row } as Record<keyof Row, unknown>;
    let clash = false;
    for (const key of Object.keys(initial) as (keyof Row)[]) {
      if (key === "stock") continue;
      if (row[key] === synced[key]) merged[key] = initial[key];
      else if (initial[key] !== synced[key] && row[key] !== initial[key]) clash = true;
    }
    if (row.stock === opened) {
      merged.stock = initial.stock;
      setOpened(initial.stock);
    }
    setSynced(initial);
    setRow(merged as Row);
    if (clash) setStale(true);
  }
  const [stockNote, setStockNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // After a save the card takes what the server stored («25 000» comes back as 25000), so it is not
  // left «не сохранено» by formatting alone — that would keep the screen's save bar and leave guard.
  const adopt = (saved: AdminVariant | void) => {
    if (!saved) return;
    const r = toRow(saved);
    setRow(r);
    setOpened(r.stock);
    setSynced(r);
    setStale(false);
    setStockNote("");
  };
  const stockChanged = !isNew && row.stock !== opened;
  const markup = markupText(row);
  const dirty = JSON.stringify(row) !== JSON.stringify(initial);
  // The latest edits for the screen's «Сохранить всё» (it runs after this render).
  const latest = useRef({ row, stockNote, opened, synced, stale });
  useEffect(() => {
    latest.current = { row, stockNote, opened, synced, stale };
  });
  useEffect(() => {
    if (!register || isNew) return;
    register(
      dirty
        ? async () => {
            const { row: r, stockNote: note, opened: o, synced: base, stale: old } = latest.current;
            if (old && !(await confirm("Записать поверх?", STALE_QUESTION, "Записать"))) {
              setOpen(true);
              throw new Error(`${title}: не сохранено, цены на сервере новее`);
            }
            let saved: AdminVariant | void;
            try {
              saved = await onSave(r, base, note, o);
            } catch (e) {
              setError(errorText(e));
              setOpen(true);
              throw e;
            }
            adopt(saved);
            setStockNote("");
          }
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onSave is recreated every render
  }, [dirty, register, isNew]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- on unmount only
  useEffect(() => () => register?.(null), []);
  const set = (key: keyof Row) => (text: string) => setRow({ ...row, [key]: text });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const num = (
    label: string,
    key: keyof Row,
    opts: { decimal?: boolean; placeholder?: string } = {},
  ) => (
    <Field
      label={label}
      value={row[key] as string}
      onChangeText={set(key)}
      keyboardType={opts.decimal === false ? "default" : "numeric"}
      placeholder={opts.placeholder}
      autoCapitalize="none"
      style={styles.half}
    />
  );

  // The line of a closed volume: «100 мл · 45 000 ₸ · 3 шт.» and its marks.
  const head = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${title}${open ? ", свернуть" : ""}`}
      testID={isNew ? "variant-new-open" : undefined}
      onPress={() => setOpen(!open)}
      style={styles.head}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Txt style={{ fontFamily: fonts.sansBold, fontSize: 15 }}>
          {isNew ? `+ ${title}` : title}
          {!isNew && (
            <Text style={{ fontFamily: fonts.sans, color: colors.muted }}>
              {" · "}
              {emptyDecant && !dirty
                ? "не заполнен"
                : `${parseMoney(row.retail_price) ? tenge(parseMoney(row.retail_price)) : "без цены"} · ${row.stock || 0} шт.`}
            </Text>
          )}
        </Txt>
        {!isNew && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {!row.is_active && <Pill tone="muted" label="скрыт" />}
            {dirty && <Pill tone="warn" label="не сохранено" />}
          </View>
        )}
      </View>
      <Ionicons name={open ? "chevron-up" : "chevron-down"} size={18} color={colors.muted} />
    </Pressable>
  );

  if (!open)
    return (
      <View
        style={[styles.card, isNew && { backgroundColor: colors.cream }]}
        testID={isNew ? "variant-new" : undefined}
      >
        {head}
        {error && <Notice tone="error">{error}</Notice>}
      </View>
    );

  return (
    <View
      style={[styles.card, isNew && { backgroundColor: colors.cream }]}
      testID={isNew ? "variant-new" : undefined}
    >
      {head}
      {tester}
      <ImageUpload
        seed={seed}
        value={row.photo_url}
        onChange={(url) => setRow({ ...row, photo_url: url })}
        previewStyle={{ width: 96, height: 96 }}
        hint="Своё фото объёма; без него — фото товара."
      />
      <View style={styles.grid}>
        {fields.volume && num("Объём, мл", "volume_ml")}
        {fields.option &&
          num("Вариант", "option", {
            decimal: false,
            placeholder: kind === "accessories" ? "Чёрная, большая…" : "Оттенок, 10 г…",
          })}
        {num("Артикул", "sku", { decimal: false })}
        {num("Остаток, шт.", "stock")}
        {num("Себестоимость, ₸", "cost_price", { placeholder: "не указана" })}
        {num("Розница, ₸", "retail_price")}
        {num("Опт, ₸", "wholesale_price")}
        {num("Кр. опт, ₸", "bulk_price")}
      </View>
      {markup && <Muted style={{ fontSize: 12 }}>{markup}</Muted>}
      {stockChanged && (
        <Field
          label={`Остаток ${opened} → ${row.stock || 0}: причина`}
          hint="Попадёт в журнал склада. Приход от поставщика удобнее оформлять «Приёмкой»."
          placeholder="Списание брака, пересчёт…"
          value={stockNote}
          onChangeText={setStockNote}
        />
      )}
      {fields.tester && (
        <Toggle
          label="Тестер"
          value={row.is_tester}
          onChange={(v) => setRow({ ...row, is_tester: v, is_decant: v ? false : row.is_decant })}
        />
      )}
      {fields.decant && (
        <Toggle
          label="Распив"
          value={row.is_decant}
          onChange={(v) => setRow({ ...row, is_decant: v, is_tester: v ? false : row.is_tester })}
        />
      )}
      <Toggle
        label="Показывать на сайте"
        value={row.is_active}
        onChange={(v) => setRow({ ...row, is_active: v })}
      />
      {!isNew && stale && dirty && (
        <Notice tone="warn">
          Цены этого объёма изменились на сервере, пока здесь были ваши правки: проверьте их перед
          сохранением.
        </Notice>
      )}
      {!isNew && !dirty && decantHint(row, decantsShown) && (
        <Muted style={{ fontSize: 12, color: colors.gold }}>{decantHint(row, decantsShown)}</Muted>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {isNew ? (
          <Button
            title="Добавить"
            testID="variant-add"
            style={{ flex: 1 }}
            loading={busy}
            disabled={(fields.volumeRequired && !row.volume_ml) || !row.retail_price}
            onPress={() =>
              void run(async () => {
                await onSave(row, initial, "", opened);
                // The next variant's form starts empty at once, not when the list reloads.
                setRow(initial);
              })
            }
          />
        ) : (
          <>
            <Button
              title="Сохранить"
              style={{ flex: 1 }}
              loading={busy}
              disabled={!dirty}
              onPress={() =>
                void run(async () => {
                  if (stale && !(await confirm("Записать поверх?", STALE_QUESTION, "Записать")))
                    return;
                  adopt(await onSave(row, synced, stockNote, opened));
                  setStockNote("");
                })
              }
            />
            <Button
              kind="danger"
              title="Удалить"
              disabled={busy}
              onPress={() => onDelete && void run(onDelete)}
            />
          </>
        )}
      </View>
      {extra}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  card: {
    gap: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 12,
    backgroundColor: colors.white,
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  half: { flexBasis: "46%", flexGrow: 1 },
  label: { fontFamily: fonts.sansSemi, fontSize: 12, letterSpacing: 0.4, color: colors.muted },
  code: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  codeText: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontSize: 12,
    color: colors.ink,
  },
});
