import { useQueryClient } from "@tanstack/react-query";
import { router, usePreventRemove, type Href } from "expo-router";
import { useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { AdminScreen, Block, Pill, Toggle, confirm } from "@/components/admin/kit";
import { Button, Chip, ErrorState, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { HomeBlockRow } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { shortDate } from "@/lib/format";
import {
  AUDIENCE_LABELS,
  dateProblem,
  homeBlockName,
  moveRow,
  toDrafts,
  toPutBody,
  type HomeAudience,
  type HomeBlockDraft,
} from "@/lib/home-model";
import { useApi } from "@/lib/queries";
import { colors, fonts } from "@/theme";

const AUDIENCES = Object.keys(AUDIENCE_LABELS) as HomeAudience[];

/** Where a block's content is made: a link under it (the website's list has the same). */
const SOURCES: Partial<Record<string, { href: Href; label: string }>> = {
  promotions: { href: "/admin/promotions", label: "Акции" },
  choice: {
    href: { pathname: "/admin/products", params: { is_new: "true" } },
    label: "Товары «Выбор Kyko»",
  },
  brands: { href: "/admin/brands", label: "Бренды" },
};

/**
 * «Главная страница», as on the website (/admin/home): the order of the home page's blocks (the
 * search stays on top), which are shown, their headings and the line under them (empty: the
 * block's own wording), the days a block is shown and to whom. Saved for the site and the app
 * at once; installed apps that predate it keep their own order.
 */
export default function HomeBlocksScreen() {
  return (
    <AdminScreen title="Главная страница" area={null}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <HomeBlocks />
      </KeyboardAvoidingView>
    </AdminScreen>
  );
}

type Message = { ok: boolean; text: string } | null;

function HomeBlocks() {
  const rows = useApi<HomeBlockRow[]>("/admin/home-blocks");
  // Here, not in the form: a save starts the form again and the message stays.
  const [msg, setMsg] = useState<Message>(null);
  if (rows.error && !rows.data)
    return <ErrorState message={rows.error.message} onRetry={() => void rows.refetch()} />;
  if (!rows.data) return <Loader />;
  // A different answer (a save, a refresh after a change on the website) starts the form again
  // from it; the same answer again leaves what is being typed alone.
  return (
    <HomeBlocksForm
      key={JSON.stringify(rows.data)}
      rows={rows.data}
      refreshing={rows.isRefetching}
      onRefresh={() => void rows.refetch()}
      msg={msg}
      setMsg={setMsg}
    />
  );
}

function HomeBlocksForm({
  rows,
  refreshing,
  onRefresh,
  msg,
  setMsg,
}: {
  rows: HomeBlockRow[];
  refreshing: boolean;
  onRefresh: () => void;
  msg: Message;
  setMsg: (msg: Message) => void;
}) {
  const queryClient = useQueryClient();
  const [saved] = useState(() => toDrafts(rows));
  const [drafts, setDrafts] = useState(saved);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify(toPutBody(drafts)) !== JSON.stringify(toPutBody(saved));
  const problems = drafts.some((d) => dateProblem(d) !== null);
  // Leaving with unsaved changes asks first (back, the back gesture); «Уйти» lets it go.
  const [leaving, setLeaving] = useState(false);
  usePreventRemove(changed && !leaving, ({ repeat }) => {
    Alert.alert("Изменения не сохранены", "Уйти без сохранения?", [
      { text: "Остаться", style: "cancel" },
      {
        text: "Уйти",
        style: "destructive",
        onPress: () => {
          setLeaving(true);
          repeat();
        },
      },
    ]);
  });

  const update = (key: string, patch: Partial<HomeBlockDraft>) => {
    setMsg(null);
    setDrafts((all) => all.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };
  const move = (index: number, by: -1 | 1) => {
    setMsg(null);
    setDrafts((all) => moveRow(all, index, by));
  };

  // The answer is the list as saved: the form starts again from it, and the home screen reloads.
  const done = async (answer: HomeBlockRow[], text: string) => {
    queryClient.setQueryData(["/admin/home-blocks", null], answer);
    await queryClient.invalidateQueries({ queryKey: ["/home"] });
    setMsg({ ok: true, text });
  };

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const answer = await api<HomeBlockRow[]>("/admin/home-blocks", {
        method: "PUT",
        body: toPutBody(drafts),
      });
      await done(answer, "Сохранено. Главная на сайте и в приложении уже такая.");
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    const ok = await confirm(
      "Вернуть как было?",
      "Все блоки встанут по порядку, станут видны всем и без дат, заголовки — свои.",
      "Вернуть",
    );
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    try {
      const answer = await api<HomeBlockRow[]>("/admin/home-blocks/reset", { method: "POST" });
      await done(answer, "Главная вернулась к исходному виду.");
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const saveButton = (
    <Button
      title="Сохранить"
      testID="home-blocks-save"
      loading={busy}
      disabled={problems || !changed}
      onPress={() => void save()}
    />
  );

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.gold} />
        }
      >
        <Muted style={{ fontSize: 13 }}>
          Блоки главной сверху вниз; поиск всегда над ними. Пустой заголовок — блок называется
          по-своему. Даты и «Кому» решают, кто и когда видит блок.
        </Muted>
        {drafts.map((d, i) => (
          <BlockRow
            key={d.key}
            draft={d}
            index={i}
            last={i === drafts.length - 1}
            onChange={(patch) => update(d.key, patch)}
            onMove={(by) => move(i, by)}
          />
        ))}

        {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
        {/* While something is unsaved, «Сохранить» is pinned under the list instead. */}
        {!changed && saveButton}
        <Button
          kind="outline"
          icon="refresh"
          title="Вернуть как было"
          testID="home-blocks-reset"
          disabled={busy}
          onPress={() => void reset()}
        />
        <Button kind="ghost" icon="home-outline" title="Открыть главную" onPress={openHome} />
      </ScrollView>
      {changed && (
        <View style={styles.pinned}>
          <Muted style={{ fontSize: 12 }}>Есть несохранённые изменения.</Muted>
          {saveButton}
        </View>
      )}
    </View>
  );
}

/** The home tab, at its first screen. */
function openHome() {
  router.navigate("/");
}

/** ««Тестеры недели» · с 1 дек по 31 дек · Оптовикам». */
function summary(d: HomeBlockDraft): string {
  const parts: string[] = [];
  const own = d.titled ? d.title.trim() : "";
  if (own) parts.push(`«${own}»`);
  const ok = dateProblem(d) === null;
  if (ok && d.starts_on && d.ends_on)
    parts.push(`${shortDate(d.starts_on)} — ${shortDate(d.ends_on)}`);
  else if (ok && d.starts_on) parts.push(`с ${shortDate(d.starts_on)}`);
  else if (ok && d.ends_on) parts.push(`до ${shortDate(d.ends_on)}`);
  if (d.audience !== "all") parts.push(AUDIENCE_LABELS[d.audience]);
  return parts.join(" · ");
}

function BlockRow({
  draft: d,
  index,
  last,
  onChange,
  onMove,
}: {
  draft: HomeBlockDraft;
  index: number;
  last: boolean;
  onChange: (patch: Partial<HomeBlockDraft>) => void;
  onMove: (by: -1 | 1) => void;
}) {
  const [open, setOpen] = useState(false);
  const problem = dateProblem(d);
  // The same name as on the website's admin; the owner's own heading is in the line under it.
  const name = homeBlockName(d.key, d.default_title);
  const note = summary(d);
  const source = SOURCES[d.key];
  return (
    <Block style={d.hidden && { opacity: 0.75 }}>
      <View style={styles.head}>
        <Txt style={styles.number}>{index + 1}</Txt>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt style={styles.name} numberOfLines={2}>
            {name}
          </Txt>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            {d.hidden && <Pill label="скрыт" tone="warn" />}
            {!!note && <Muted style={{ fontSize: 12 }}>{note}</Muted>}
          </View>
        </View>
        <Button
          small
          kind="outline"
          title="↑"
          accessibilityLabel={`${name}: выше`}
          disabled={index === 0}
          onPress={() => onMove(-1)}
        />
        <Button
          small
          kind="outline"
          title="↓"
          accessibilityLabel={`${name}: ниже`}
          disabled={last}
          onPress={() => onMove(1)}
        />
      </View>
      {source && (
        <Pressable accessibilityRole="link" onPress={() => router.push(source.href)} hitSlop={4}>
          <Txt style={styles.link}>{source.label} →</Txt>
        </Pressable>
      )}
      <Toggle
        label="Показывать"
        value={!d.hidden}
        onChange={(on) => onChange({ hidden: !on })}
        testID={`home-block-shown-${d.key}`}
      />
      <Button
        small
        kind="ghost"
        icon={open ? "chevron-up" : "create-outline"}
        title={open ? "Свернуть" : "Заголовок, даты, кому"}
        testID={`home-block-edit-${d.key}`}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <View style={{ gap: 12 }}>
          {d.titled ? (
            <>
              <Field
                label="Заголовок"
                placeholder={d.default_title}
                value={d.title}
                maxLength={120}
                onChangeText={(title) => onChange({ title })}
                testID={`home-block-title-${d.key}`}
              />
              <Field
                label="Подзаголовок"
                placeholder={d.default_subtitle ?? "Без подзаголовка"}
                value={d.subtitle}
                maxLength={200}
                onChangeText={(subtitle) => onChange({ subtitle })}
              />
              <Muted style={{ fontSize: 12 }}>Пусто — заголовок блока по умолчанию.</Muted>
            </>
          ) : (
            <Muted style={{ fontSize: 13 }}>
              У этого блока нет заголовка: его не переименовать.
            </Muted>
          )}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <DayField
              label="С"
              value={d.starts_on}
              onChange={(starts_on) => onChange({ starts_on })}
            />
            <DayField label="По" value={d.ends_on} onChange={(ends_on) => onChange({ ends_on })} />
          </View>
          {problem && <Notice tone="warn">{problem}</Notice>}
          <View style={{ gap: 6 }}>
            <Txt style={styles.label}>Кому</Txt>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {AUDIENCES.map((a) => (
                <Chip
                  key={a}
                  label={AUDIENCE_LABELS[a]}
                  active={d.audience === a}
                  onPress={() => onChange({ audience: a })}
                />
              ))}
            </View>
          </View>
        </View>
      )}
    </Block>
  );
}

/** A day as the API takes it, 2026-11-30, as in «Акции»; empty: no limit. */
function DayField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <Field
        label={label}
        placeholder="ГГГГ-ММ-ДД"
        value={value}
        onChangeText={(t) => onChange(t.replace(/[^\d-]/g, "").slice(0, 10))}
        keyboardType="numbers-and-punctuation"
        autoCapitalize="none"
      />
      {value !== "" && <Chip label="Очистить" onPress={() => onChange("")} />}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  number: { fontFamily: fonts.serif, fontSize: 22, color: colors.gold, minWidth: 22 },
  name: { fontFamily: fonts.sansSemi, fontSize: 15 },
  label: { fontFamily: fonts.sansSemi, fontSize: 13, color: colors.ink },
  link: { fontFamily: fonts.sansSemi, fontSize: 13, color: colors.goldDark },
  pinned: {
    gap: 6,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
});
