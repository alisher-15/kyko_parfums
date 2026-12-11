import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Sheet } from "@/components/catalog";
import { Button, Chip, Muted } from "@/components/ui";
import { MONTHS, WEEKDAYS, isIsoDate, monthGrid, monthOf, shopDate } from "@/lib/admin-periods";
import { dayMonth } from "@/lib/format";
import { colors, fonts, radius } from "@/theme";

/**
 * A date picked on a month grid instead of typed as ГГГГ-ММ-ДД: the field shows the date, a tap
 * opens the month under it. Plain JS (no native date picker), so it works in the current build.
 * `value` and `onChange` use YYYY-MM-DD, "" for no date.
 */
export function DatePicker({
  label,
  hint,
  value,
  onChange,
  quick = [],
  placeholder = "Выбрать дату",
  clearable = true,
  testID,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  /** Quick choices: a chip's text and the days from today. */
  quick?: [string, number][];
  placeholder?: string;
  clearable?: boolean;
  testID?: string;
}) {
  const today = shopDate();
  const [open, setOpen] = useState(false);
  const pick = (day: string) => {
    onChange(day);
    setOpen(false);
  };
  const fromToday = (days: number) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value ? dayMonth(value) : placeholder}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.field}
      >
        <Text style={[styles.fieldText, !value && { color: colors.muted }]}>
          {isIsoDate(value) ? `${dayMonth(value)} ${value.slice(0, 4)}` : placeholder}
        </Text>
        <Ionicons name="calendar-outline" size={18} color={colors.muted} />
      </Pressable>
      {open && <MonthCalendar value={value} onPick={pick} />}
      {(quick.length > 0 || (clearable && value !== "")) && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {quick.map(([text, days]) => (
            <Chip key={text} label={text} onPress={() => pick(fromToday(days))} />
          ))}
          {clearable && value !== "" && <Chip label="Очистить" onPress={() => pick("")} />}
        </View>
      )}
      {hint && <Muted style={{ fontSize: 12 }}>{hint}</Muted>}
    </View>
  );
}

/**
 * One month's grid, opened on the month of `value` (else today's), with arrows to the months
 * around it. Day cells are at least 44 pt high and share the full width they are given.
 */
export function MonthCalendar({
  value,
  onPick,
  marked,
}: {
  value: string;
  onPick: (day: string) => void;
  /** Another day to show (the other end of a range); the grid opens on it when `value` is "". */
  marked?: string;
}) {
  const today = shopDate();
  const [month, setMonth] = useState(() =>
    monthOf(isIsoDate(value) ? value : marked && isIsoDate(marked) ? marked : today),
  );
  const [y, m] = month.split("-").map(Number);
  return (
    <View style={styles.calendar}>
      <View style={styles.head}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Предыдущий месяц"
          hitSlop={8}
          style={styles.arrow}
          onPress={() => setMonth(monthOf(`${month}-01`, -1))}
        >
          <Ionicons name="chevron-back" size={20} color={colors.ink} />
        </Pressable>
        <Text style={styles.month}>
          {MONTHS[m - 1]} {y}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Следующий месяц"
          hitSlop={8}
          style={styles.arrow}
          onPress={() => setMonth(monthOf(`${month}-01`, 1))}
        >
          <Ionicons name="chevron-forward" size={20} color={colors.ink} />
        </Pressable>
      </View>
      <View style={styles.week}>
        {WEEKDAYS.map((d) => (
          <Text key={d} style={[styles.cell, styles.weekday]}>
            {d}
          </Text>
        ))}
      </View>
      {monthGrid(month).map((week, i) => (
        <View key={i} style={styles.week}>
          {week.map((day, j) =>
            day ? (
              <Pressable
                key={day}
                accessibilityRole="button"
                accessibilityLabel={`${dayMonth(day)} ${day.slice(0, 4)}`}
                accessibilityState={{ selected: day === value }}
                onPress={() => onPick(day)}
                style={[
                  styles.cell,
                  styles.day,
                  day === today && styles.today,
                  day === marked && styles.marked,
                  day === value && styles.selected,
                ]}
              >
                <Text
                  style={[
                    styles.dayText,
                    day === value && { color: colors.white, fontFamily: fonts.sansBold },
                  ]}
                >
                  {Number(day.slice(8))}
                </Text>
              </Pressable>
            ) : (
              <View key={`e${j}`} style={styles.cell} />
            ),
          )}
        </View>
      ))}
    </View>
  );
}

const longDate = (day: string) => `${dayMonth(day)} ${day.slice(0, 4)}`;

/**
 * A range of days (the orders list's «Период»): one compact field; a tap opens a sheet with
 * one full-width calendar at a time, first «С даты», then «По дату». Fits a small phone: the
 * sheet scrolls, the list's header stays short. `from`/`to` are YYYY-MM-DD or "" (open end).
 */
export function DateRangePicker({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"from" | "to">("from");
  // The days being chosen in the sheet; applied by «Готово».
  const [draft, setDraft] = useState({ from, to });
  const show = () => {
    setDraft({ from, to });
    setStep("from");
    setOpen(true);
  };
  const pick = (day: string) => {
    if (step === "from") {
      setDraft({ from: day, to: draft.to && draft.to < day ? "" : draft.to });
      setStep("to");
    } else {
      // A «по» before «с»: the two ends swap.
      setDraft(
        draft.from && day < draft.from ? { from: day, to: draft.from } : { ...draft, to: day },
      );
    }
  };
  const text =
    from || to
      ? `${from ? longDate(from) : "Начало"} — ${to ? longDate(to) : "сегодня"}`
      : "Выбрать дни";
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Период: ${text}`}
        onPress={show}
        style={styles.field}
      >
        <Text
          style={[styles.fieldText, !(from || to) && { color: colors.muted }]}
          numberOfLines={1}
        >
          {text}
        </Text>
        <Ionicons name="calendar-outline" size={18} color={colors.muted} />
      </Pressable>
      <Sheet
        visible={open}
        title="Период"
        onClose={() => setOpen(false)}
        footer={
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              kind="outline"
              title="Сбросить"
              style={{ flex: 1 }}
              onPress={() => setDraft({ from: "", to: "" })}
            />
            <Button
              title="Готово"
              style={{ flex: 1 }}
              onPress={() => {
                onChange(draft.from, draft.to);
                setOpen(false);
              }}
            />
          </View>
        }
      >
        <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
          {(["from", "to"] as const).map((k) => (
            <Pressable
              key={k}
              accessibilityRole="tab"
              accessibilityState={{ selected: step === k }}
              onPress={() => setStep(k)}
              style={[styles.step, step === k && styles.stepActive]}
            >
              <Text style={styles.label}>{k === "from" ? "С даты" : "По дату"}</Text>
              <Text style={styles.fieldText} numberOfLines={1}>
                {draft[k] ? longDate(draft[k]) : k === "from" ? "Начало" : "Сегодня"}
              </Text>
            </Pressable>
          ))}
        </View>
        <MonthCalendar
          key={step}
          value={draft[step]}
          marked={step === "from" ? draft.to : draft.from}
          onPick={pick}
        />
        <Muted style={{ fontSize: 12, marginTop: 8 }}>
          {step === "from"
            ? "Выберите первый день, затем последний. Дни считаются по времени магазина."
            : "Выберите последний день. Без него — по сегодня."}
        </Muted>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  label: { fontFamily: fonts.sansSemi, fontSize: 12, letterSpacing: 0.4, color: colors.muted },
  field: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.field,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  fieldText: { fontFamily: fonts.sans, fontSize: 16, color: colors.ink },
  calendar: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 8,
    gap: 2,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  month: { fontFamily: fonts.sansBold, fontSize: 15, color: colors.ink },
  week: { flexDirection: "row" },
  // At least 44 pt: a finger's target (Apple's minimum).
  cell: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44 },
  weekday: { fontFamily: fonts.sansSemi, fontSize: 11, color: colors.muted, textAlign: "center" },
  day: { borderRadius: radius.pill },
  today: { borderWidth: 1, borderColor: colors.gold },
  selected: { backgroundColor: colors.gold },
  marked: { backgroundColor: colors.line },
  arrow: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  step: {
    flex: 1,
    gap: 2,
    borderWidth: 1,
    borderColor: colors.field,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: colors.white,
  },
  stepActive: { borderColor: colors.gold, borderWidth: 2 },
  dayText: { fontFamily: fonts.sans, fontSize: 15, color: colors.ink },
});
