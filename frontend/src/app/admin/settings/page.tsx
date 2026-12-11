"use client";

import { useState, type FormEvent } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { RateCard } from "@/components/admin/RateCard";
import { TelegramCard } from "@/components/admin/TelegramCard";
import { ErrorBox, Field, Spinner, SuccessBox } from "@/components/ui";
import { api } from "@/lib/api";
import { CURRENCY, dateTime, money } from "@/lib/format";
import type { PricingMode, PricingSettings } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function PricingSettingsPage() {
  const { data, error, reload } = useApi<PricingSettings>("/admin/settings/pricing");
  if (error) return <ErrorBox>{error.message}</ErrorBox>;
  if (!data) return <Spinner />;
  return (
    <div className="max-w-3xl space-y-8">
      <AdminHeader title="Настройки" />
      {/* Not keyed by updated_at: a remount after «Сохранить» would also wipe what is typed but
          not saved yet in the dollar rate and Telegram cards inside. */}
      <SettingsBody initial={data} onSaved={reload} />
    </div>
  );
}

type SettingsForm = ReturnType<typeof formOf>;

function formOf(s: PricingSettings) {
  return {
    mode: s.mode,
    wholesale_min_order_amount: String(s.wholesale_min_order_amount),
    bulk_min_order_amount: String(s.bulk_min_order_amount),
    wholesale_min_item_qty: String(s.wholesale_min_item_qty),
    bulk_min_item_qty: String(s.bulk_min_item_qty),
    max_store_discount_percent: String(s.max_store_discount_percent),
    show_next_tier: s.show_next_tier,
    show_decants: s.show_decants ?? true,
    next_tier_terms: s.next_tier_terms ?? "",
  };
}

/** The line under «Дополнительно» about the thresholds as they are saved now. */
function thresholdsNow(s: PricingSettings) {
  if (s.mode === "order_total") {
    if (!s.wholesale_min_order_amount && !s.bulk_min_order_amount) {
      return "Сейчас оба порога — 0: оптовая цена зависит только от роли.";
    }
    return `Сейчас: опт — заказ от ${money(s.wholesale_min_order_amount)}, крупный опт — от ${money(s.bulk_min_order_amount)}.`;
  }
  if (s.wholesale_min_item_qty <= 1 && s.bulk_min_item_qty <= 1) {
    return "Сейчас оба порога — 1 шт.: оптовая цена зависит только от роли.";
  }
  return `Сейчас: опт — от ${s.wholesale_min_item_qty} шт. одной позиции, крупный опт — от ${s.bulk_min_item_qty} шт.`;
}

/**
 * The everyday switches first (decants, the bulk price for wholesale buyers, the till's
 * discount), then the dollar rate and Telegram, and the price thresholds folded under
 * «Дополнительно» (production keeps them at 0). Both forms save the same settings row, with all
 * of its fields, so an unsaved change in one is never lost by saving the other.
 */
function SettingsBody({
  initial,
  onSaved,
}: {
  initial: PricingSettings;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<SettingsForm>(() => formOf(initial));
  // Which of the two forms was saved last, to show its message under it alone.
  const [savedIn, setSavedIn] = useState<"main" | "thresholds" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; where: "main" | "thresholds" } | null>(null);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [key]: e.target.value });

  const submit = (where: "main" | "thresholds") => async (e: FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setSavedIn(null);
    if (
      (initial.show_decants ?? true) &&
      !form.show_decants &&
      !window.confirm(
        "Скрыть все распивы у покупателей? На сайте и в приложении их перестанут видеть; в админке и на кассе они останутся.",
      )
    ) {
      return;
    }
    try {
      const fresh = await api<PricingSettings>("/admin/settings/pricing", {
        method: "PUT",
        body: {
          mode: form.mode,
          wholesale_min_order_amount: Number(form.wholesale_min_order_amount || 0),
          bulk_min_order_amount: Number(form.bulk_min_order_amount || 0),
          wholesale_min_item_qty: Number(form.wholesale_min_item_qty || 1),
          bulk_min_item_qty: Number(form.bulk_min_item_qty || 1),
          max_store_discount_percent: Number(form.max_store_discount_percent.replace(",", ".") || 0),
          show_next_tier: form.show_next_tier,
          show_decants: form.show_decants,
          next_tier_terms: form.next_tier_terms.trim() || null,
        },
      });
      // The form shows what was saved (numbers as the server keeps them).
      setForm(formOf(fresh));
      setSavedIn(where);
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err), where });
    }
  };

  const status = (where: "main" | "thresholds") => (
    <>
      {msg?.where === where && (msg.ok ? <SuccessBox>{msg.text}</SuccessBox> : <ErrorBox>{msg.text}</ErrorBox>)}
      {savedIn === where && !msg && (
        <SuccessBox>Настройки сохранены — новые правила уже действуют на сайте.</SuccessBox>
      )}
      <div className="flex items-center gap-4">
        <button className="btn btn-primary">Сохранить</button>
        {initial.updated_at && (
          <span className="text-xs text-muted">Изменено {dateTime(initial.updated_at)}</span>
        )}
      </div>
    </>
  );

  const thresholds = (
    <form onSubmit={submit("thresholds")} className="space-y-6">
      <p className="text-sm text-muted">
        У каждого объёма три цены: розница, опт и крупный опт. Роль пользователя определяет лучшую
        доступную ему цену, а порог — когда она применяется. Если порог не достигнут, заказ
        считается по рознице, а в корзине покупатель видит, сколько не хватает.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Mode
          current={form.mode}
          onSelect={(mode) => setForm({ ...form, mode })}
          value="order_total"
          title="По сумме заказа"
          text="Оптовая цена применяется ко всему заказу, если его сумма (по оптовым ценам) не меньше порога."
        />
        <Mode
          current={form.mode}
          onSelect={(mode) => setForm({ ...form, mode })}
          value="item_quantity"
          title="По количеству единиц"
          text="Оптовая цена применяется к позиции, если её количество в заказе не меньше порога."
        />
      </div>

      <div className="card grid gap-4 p-5 sm:grid-cols-2">
        {form.mode === "order_total" ? (
          <>
            <Field label={`Опт: минимальная сумма, ${CURRENCY}`} hint="0 — без порога">
              <input
                className="input"
                inputMode="decimal"
                value={form.wholesale_min_order_amount}
                onChange={set("wholesale_min_order_amount")}
              />
            </Field>
            <Field label={`Крупный опт: минимальная сумма, ${CURRENCY}`}>
              <input
                className="input"
                inputMode="decimal"
                value={form.bulk_min_order_amount}
                onChange={set("bulk_min_order_amount")}
              />
            </Field>
          </>
        ) : (
          <>
            <Field label="Опт: минимум штук одной позиции" hint="1 — без порога">
              <input
                className="input"
                inputMode="numeric"
                value={form.wholesale_min_item_qty}
                onChange={set("wholesale_min_item_qty")}
              />
            </Field>
            <Field label="Крупный опт: минимум штук одной позиции">
              <input
                className="input"
                inputMode="numeric"
                value={form.bulk_min_item_qty}
                onChange={set("bulk_min_item_qty")}
              />
            </Field>
          </>
        )}
      </div>
      {status("thresholds")}
    </form>
  );

  return (
    <>
      <form onSubmit={submit("main")} className="space-y-6">
        <div className="card space-y-3 p-5">
          <div className="font-semibold">Распивы</div>
          <p className="text-sm text-muted">
            Общий выключатель. Включён всегда, кроме случая, когда нужно разом убрать все распивы:
            тогда покупатели не видят их ни на сайте, ни в приложении и не могут заказать, а в
            админке и на кассе они остаются. При включённом выключателе покупатель видит распив,
            у которого стоит галочка «На сайте» и задана цена (в карточке товара у каждого
            распива написано, почему он не виден).
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-gold"
              checked={form.show_decants}
              onChange={(e) => setForm({ ...form, show_decants: e.target.checked })}
            />
            Показывать распивы на сайте и в приложении (общий выключатель)
          </label>
        </div>

        <div className="card space-y-3 p-5">
          <div className="font-semibold">Цена крупного опта для оптовиков</div>
          <p className="text-sm text-muted">
            Оптовым клиентам показывается «ваша следующая цена» — цена крупного опта с кнопкой
            «Запросить крупный опт», а в корзине — сколько стоил бы заказ на крупном опте. Розничным
            клиентам и гостям оптовые цены не показываются никогда.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-gold"
              checked={form.show_next_tier}
              onChange={(e) => setForm({ ...form, show_next_tier: e.target.checked })}
            />
            Показывать оптовикам цену крупного опта
          </label>
          <Field label="Условия перехода на крупный опт (видят оптовики)">
            <textarea
              className="input min-h-20"
              placeholder="Например: от 300 000 ₸ закупок в месяц. Напишите нам — подключим за день."
              value={form.next_tier_terms}
              onChange={set("next_tier_terms")}
            />
          </Field>
        </div>

        <div className="card p-5">
          <div className="mb-1 font-semibold">Касса</div>
          <p className="mb-3 text-sm text-muted">
            Максимальная скидка, которую кассир может дать на позицию.
          </p>
          <Field label="Максимальная скидка, %" className="max-w-xs">
            <input
              className="input"
              inputMode="decimal"
              value={form.max_store_discount_percent}
              onChange={set("max_store_discount_percent")}
            />
          </Field>
        </div>

        {status("main")}
      </form>
      <RateCard />
      <TelegramCard />
      <details className="card p-5">
        <summary className="cursor-pointer font-semibold">
          Дополнительно: пороги оптовых цен
          <span className="block text-sm font-normal text-muted">{thresholdsNow(initial)}</span>
        </summary>
        <div className="mt-4">{thresholds}</div>
      </details>
    </>
  );
}

function Mode({
  value,
  current,
  onSelect,
  title,
  text,
}: {
  value: PricingMode;
  current: PricingMode;
  onSelect: (mode: PricingMode) => void;
  title: string;
  text: string;
}) {
  return (
    <label
      className={`card flex cursor-pointer gap-3 p-4 ${current === value ? "border-gold ring-2 ring-gold/20" : ""}`}
    >
      <input
        type="radio"
        name="mode"
        className="mt-1 accent-gold"
        checked={current === value}
        onChange={() => onSelect(value)}
      />
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="text-sm text-muted">{text}</span>
      </span>
    </label>
  );
}
