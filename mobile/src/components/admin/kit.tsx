import Ionicons from "@expo/vector-icons/Ionicons";
import { Stack } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { ProductImage } from "@/components/product";
import { Card, Chip, EmptyState, Loader, Muted, Title, Txt } from "@/components/ui";
import type { VariantSearchItem } from "@/lib/admin-types";
import { pickerShown, type PickerOption } from "@/lib/chip-picker";
import { useAuth } from "@/lib/auth";
import { tenge, volumeLabel } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { may, type Area } from "@/lib/staff";
import { colors, fonts, radius } from "@/theme";

/** «Are you sure?» — the phone's dialog, or the browser's in the web build. */
export function confirm(title: string, message: string, ok = "Да"): Promise<boolean> {
  if (Platform.OS === "web") {
    return Promise.resolve(globalThis.confirm?.(`${title}\n\n${message}`) ?? true);
  }
  return new Promise((resolve) =>
    Alert.alert(title, message, [
      { text: "Отмена", style: "cancel", onPress: () => resolve(false) },
      { text: ok, style: "destructive", onPress: () => resolve(true) },
    ]),
  );
}

/**
 * A section of the admin: checks the role (the API checks it again) and sets the title.
 * `area` null: the owner's alone.
 */
export function AdminScreen({
  title,
  area,
  children,
}: {
  title: string;
  area: Area | null;
  children: ReactNode;
}) {
  const { user } = useAuth();
  return (
    <>
      <Stack.Screen options={{ title }} />
      {may(user?.role, area) ? (
        children
      ) : (
        <EmptyState
          icon="lock-closed-outline"
          title="Нет доступа"
          text="Этот раздел открыт владельцу магазина."
        />
      )}
    </>
  );
}

/** A titled block of a form or a card. */
export function Block({
  title,
  right,
  children,
  style,
}: {
  title?: string;
  right?: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Card style={[{ gap: 12 }, style]}>
      {(title || right) && (
        <View style={styles.blockHead}>
          {title && <Title style={{ fontSize: 20, lineHeight: 25, flex: 1 }}>{title}</Title>}
          {right}
        </View>
      )}
      {children}
    </Card>
  );
}

/** «Label ........ value» */
export function KV({
  label,
  value,
  strong,
  color,
}: {
  label: string;
  value: ReactNode;
  strong?: boolean;
  color?: string;
}) {
  return (
    <View style={styles.kv}>
      <Muted style={{ fontSize: 14, flexShrink: 1 }}>{label}</Muted>
      <Txt
        style={[
          { fontSize: 14, textAlign: "right", flexShrink: 1 },
          strong && { fontFamily: fonts.sansBold },
          color ? { color } : null,
        ]}
      >
        {value}
      </Txt>
    </View>
  );
}

/** Tabs in a row that scrolls sideways: statuses, kinds. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 6, paddingHorizontal: 16 }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={[styles.seg, on && styles.segOn]}
          >
            <Text style={[styles.segText, on && { color: colors.white }]}>
              {o.label}
              {o.count !== undefined ? ` · ${o.count}` : ""}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A search box that reports its text a moment after typing stops. */
export function SearchBox({
  value,
  onChange,
  placeholder,
  testID,
}: {
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  testID?: string;
}) {
  const [text, setText] = useState(value);
  // Set from outside (a scanned barcode): the field shows it (React's «adjust state on a prop
  // change»; the field's own pause-and-send leaves it as typed).
  const [given, setGiven] = useState(value);
  if (given !== value) {
    setGiven(value);
    if (text.trim() !== value) setText(value);
  }
  useEffect(() => {
    const t = setTimeout(() => {
      if (text.trim() !== value) onChange(text.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [text, value, onChange]);
  return (
    <View style={styles.search}>
      <Ionicons name="search" size={18} color={colors.muted} />
      <TextInput
        testID={testID}
        value={text}
        onChangeText={setText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        autoCorrect={false}
        autoCapitalize="none"
        style={styles.searchInput}
        accessibilityLabel={placeholder}
      />
      {!!text && (
        <Pressable accessibilityLabel="Очистить" onPress={() => setText("")} hitSlop={8}>
          <Ionicons name="close-circle" size={18} color={colors.faint} />
        </Pressable>
      )}
    </View>
  );
}

/** Find a volume by name, SKU or barcode (the till's search) and pick it. */
export function VariantSearch({
  onPick,
  placeholder = "Название, артикул или штрихкод",
  showCost = false,
  initialQuery = "",
}: {
  onPick: (item: VariantSearchItem) => void;
  placeholder?: string;
  showCost?: boolean;
  /** A search to start with (the user can change it). */
  initialQuery?: string;
}) {
  const [q, setQ] = useState(initialQuery);
  const { data, isFetching } = useApi<VariantSearchItem[]>(q ? "/admin/store/variants" : null, {
    q,
    limit: 20,
  });
  return (
    <View style={{ gap: 8 }}>
      <SearchBox value={q} onChange={setQ} placeholder={placeholder} testID="variant-search" />
      {q !== "" && isFetching && !data && <Loader />}
      {q !== "" && data?.length === 0 && <Muted style={{ fontSize: 13 }}>Ничего не нашлось</Muted>}
      {q !== "" &&
        data?.map((v) => (
          <VariantRow
            key={v.variant_id}
            item={v}
            showCost={showCost}
            onPress={() => onPick(v)}
            testID={`pick-${v.variant_id}`}
          />
        ))}
    </View>
  );
}

export function VariantRow({
  item: v,
  onPress,
  right,
  showCost,
  testID,
}: {
  item: Pick<
    VariantSearchItem,
    | "product_id"
    | "brand_name"
    | "product_name"
    | "volume_ml"
    | "option"
    | "is_tester"
    | "is_decant"
    | "sku"
    | "image_url"
    | "stock"
    | "retail_price"
    | "cost_price"
  >;
  onPress?: () => void;
  right?: ReactNode;
  showCost?: boolean;
  testID?: string;
}) {
  const body = (
    <>
      <ProductImage uri={v.image_url} seed={v.product_id} style={styles.thumb} iconSize={18} />
      <View style={{ flex: 1, gap: 1 }}>
        <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }} numberOfLines={2}>
          {v.brand_name} {v.product_name}
        </Txt>
        <Muted style={{ fontSize: 12 }}>
          {volumeLabel(v.volume_ml, v.is_tester, v.option, v.is_decant)}
          {v.sku ? ` · ${v.sku}` : ""} · остаток {v.stock}
        </Muted>
        <Txt style={{ fontSize: 13 }}>
          {tenge(v.retail_price)}
          {showCost && v.cost_price !== null ? (
            <Text style={{ color: colors.muted }}> · себест. {tenge(v.cost_price)}</Text>
          ) : null}
        </Txt>
      </View>
      {right}
    </>
  );
  if (!onPress) return <View style={styles.variantRow}>{body}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.variantRow, pressed && { backgroundColor: colors.goldSoft }]}
    >
      {body}
    </Pressable>
  );
}

/** A small colored label: a document's state, a user's role. */
export function Pill({
  label,
  tone = "muted",
}: {
  label: string;
  tone?: "ok" | "warn" | "muted" | "gold" | "danger";
}) {
  const t = {
    ok: { bg: colors.okSoft, fg: colors.ok },
    warn: { bg: colors.warnSoft, fg: colors.warn },
    muted: { bg: "#f5f5f4", fg: colors.muted },
    gold: { bg: colors.goldSoft, fg: colors.goldDark },
    danger: { bg: colors.dangerSoft, fg: colors.danger },
  }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: t.bg }]}>
      <Text style={[styles.pillText, { color: t.fg }]}>{label}</Text>
    </View>
  );
}

/** A labelled on/off switch: «Показывать на сайте», «Выбор Kyko». */
export function Toggle({
  label,
  value,
  onChange,
  hint,
  testID,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
  hint?: string;
  testID?: string;
}) {
  return (
    <View style={styles.toggle}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt style={{ fontSize: 14 }}>{label}</Txt>
        {hint && <Muted style={{ fontSize: 12 }}>{hint}</Muted>}
      </View>
      <Switch
        testID={testID}
        value={value}
        onValueChange={onChange}
        trackColor={{ true: colors.gold, false: colors.line }}
        thumbColor={colors.white}
        accessibilityLabel={label}
      />
    </View>
  );
}

/** Over this many options the picker gets a search field and shows the first matches only. */
const PICKER_SEARCH_FROM = 12;
const PICKER_SHOWN = 24;

/**
 * One choice out of a few, as chips that wrap: a brand, a gender, a supplier. Over a dozen options
 * it gets a search and shows the first `shown` matches; the chosen one always stays in sight, and
 * with `clearable` it carries a × that clears it. An option's `search` is what the search looks in
 * when the label has more («Chanel · 42»). `pinned` options stay right after `allowNone`, outside
 * the search and the limit («Без раздела»).
 */
export function ChipPicker<T extends string | number>({
  label,
  value,
  options,
  onChange,
  allowNone,
  pinned = [],
  shown: limit = PICKER_SHOWN,
  placeholder,
  clearable = false,
  onCreate,
  createLabel = "Создать",
}: {
  label?: string;
  value: T | null;
  options: PickerOption<T>[];
  onChange: (value: T | null) => void;
  allowNone?: string;
  pinned?: PickerOption<T>[];
  /** How many matches to show before «Ещё N — уточните поиск». */
  shown?: number;
  placeholder?: string;
  clearable?: boolean;
  /** With it, a search that matches no option exactly offers «+ {createLabel} «typed»». */
  onCreate?: (name: string) => Promise<void>;
  createLabel?: string;
}) {
  // A hundred brands from the price lists must not be a wall of chips: search, then pick.
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const searchable = options.length > PICKER_SEARCH_FROM || !!onCreate;
  const needle = searchable ? q.trim() : "";
  const picked = pickerShown(options, {
    query: needle,
    selected: value,
    limit: searchable ? limit : options.length,
  });
  return (
    <View style={{ gap: 6 }}>
      {label && <Text style={styles.label}>{label}</Text>}
      {searchable && (
        <SearchBox
          value={q}
          onChange={setQ}
          placeholder={placeholder ?? `Найти: ${options.length} вариантов`}
        />
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {allowNone && !needle && (
          <Chip label={allowNone} active={value === null} onPress={() => onChange(null)} />
        )}
        {pinned.map((o) => (
          <Chip
            key={`pinned-${String(o.value)}`}
            label={o.label}
            active={o.value === value}
            onPress={() => onChange(o.value)}
          />
        ))}
        {picked.shown.map((o) =>
          clearable && o.value === value ? (
            <Pressable
              key={String(o.value)}
              onPress={() => onChange(null)}
              accessibilityRole="button"
              accessibilityLabel={`${o.label}: убрать`}
              style={styles.picked}
            >
              <Text style={styles.pickedText} numberOfLines={1}>
                {o.label}
              </Text>
              <Ionicons name="close" size={15} color={colors.white} />
            </Pressable>
          ) : (
            <Chip
              key={String(o.value)}
              label={o.label}
              active={o.value === value}
              onPress={() => onChange(o.value)}
            />
          ),
        )}
      </View>
      {picked.hidden > 0 && (
        <Muted style={{ fontSize: 12 }}>Ещё {picked.hidden} — уточните поиск</Muted>
      )}
      {needle && picked.matching === 0 && !onCreate && (
        <Muted style={{ fontSize: 12 }}>Ничего не найдено</Muted>
      )}
      {onCreate &&
        needle &&
        !options.some((o) => o.label.trim().toLowerCase() === needle.toLowerCase()) && (
          <Chip
            label={creating ? "Создаём…" : `+ ${createLabel} «${q.trim()}»`}
            onPress={
              creating
                ? undefined
                : () => {
                    setCreating(true);
                    setCreateError(null);
                    onCreate(q.trim())
                      .then(() => setQ(""))
                      .catch((e: unknown) =>
                        setCreateError(e instanceof Error ? e.message : String(e)),
                      )
                      .finally(() => setCreating(false));
                  }
            }
          />
        )}
      {createError && <Muted style={{ fontSize: 12, color: colors.danger }}>{createError}</Muted>}
    </View>
  );
}

/** Whole tenge typed into a field: "12 500" → 12500; empty → null. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/\s/g, "").replace(",", ".");
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

export function moneyText(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

const styles = StyleSheet.create({
  toggle: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  label: { fontFamily: fonts.sansSemi, fontSize: 12, letterSpacing: 0.4, color: colors.muted },
  blockHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  kv: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  seg: {
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.white,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  segOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  segText: { fontFamily: fonts.sansSemi, fontSize: 13, color: colors.ink },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    height: 46,
  },
  searchInput: { flex: 1, fontFamily: fonts.sans, fontSize: 16, color: colors.ink, height: "100%" },
  variantRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 8,
  },
  thumb: { width: 52, height: 52, borderRadius: radius.sm, overflow: "hidden" },
  pill: {
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    alignSelf: "flex-start",
  },
  pillText: { fontFamily: fonts.sansBold, fontSize: 11 },
  // A chosen chip with its ×, the look of an active `Chip`.
  picked: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: colors.velvet,
    backgroundColor: colors.velvet,
    borderRadius: radius.sm,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 7,
    maxWidth: "100%",
  },
  pickedText: { flexShrink: 1, fontFamily: fonts.sansMedium, fontSize: 13, color: colors.white },
});
