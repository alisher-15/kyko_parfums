"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Consent } from "@/components/Consent";
import { QuoteHints } from "@/components/QuoteHints";
import { Empty, ErrorBox, Field, Spinner } from "@/components/ui";
import { orderOrigin } from "@/lib/analytics";
import { ApiError, api, newNonce, requestKey, sessionWasEnded } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { TengeNote, useCurrency } from "@/lib/currency";
import { formatPhone, isFullPhone, itemLabel } from "@/lib/format";
import { rememberGuestOrder } from "@/lib/guest-orders";
import type { Order, User } from "@/lib/types";
import { useQuote } from "@/lib/use-quote";

// A guest's order comes back with the secret of its link.
type PlacedOrder = Order & { guest_key: string | null };

/** Checkout with an account or without one (a guest pays retail prices; see README). */
export default function CheckoutPage() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner />;
  // Logging in or out starts the form again with that person's details.
  return <Checkout key={user?.id ?? "guest"} user={user} />;
}

type Form = {
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  delivery_city: string;
  delivery_address: string;
  comment: string;
};

// What was typed survives a remount: logging in from here, or a session that ended meanwhile.
const DRAFT_KEY = "kyko.checkout";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function loadDraft(): Partial<Form> {
  try {
    return JSON.parse(storage()?.getItem(DRAFT_KEY) ?? "{}") as Partial<Form>;
  } catch {
    return {};
  }
}

function saveDraft(form: Form | null): void {
  try {
    if (form) storage()?.setItem(DRAFT_KEY, JSON.stringify(form));
    else storage()?.removeItem(DRAFT_KEY);
  } catch {
    // storage unavailable (private mode): the form simply isn't kept
  }
}

function Checkout({ user }: { user: User | null }) {
  const { items, clear, ready } = useCart();
  const { quote, loading, error: quoteError, retry } = useQuote();
  const { money } = useCurrency();
  const router = useRouter();
  const [form, setFormState] = useState<Form>(() => {
    const draft = loadDraft();
    const typed = Object.fromEntries(Object.entries(draft).filter(([, v]) => v));
    return {
      contact_name: user?.full_name ?? "",
      contact_phone: user?.phone ?? "",
      // A login like "admin" is not a deliverable address — don't prefill it into an email field.
      contact_email: user?.email.includes("@") ? user.email : "",
      delivery_city: "",
      delivery_address: "",
      comment: "",
      ...typed,
    };
  });
  const setForm = (next: Form) => {
    setFormState(next);
    saveDraft(next);
  };
  // The server ended the session (before or on sending): the form comes back as a guest's, with
  // what was typed and a note — never quietly a guest order at retail prices.
  const [sessionEnded] = useState(() => !user && sessionWasEnded());
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // This checkout's key: pressing again after a lost answer returns the order already placed.
  const nonce = useRef<string | null>(null);

  if (!ready) return <Spinner />;
  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <Empty title="Корзина пуста">
          <Link href="/catalog" className="btn btn-primary mt-2">
            В каталог
          </Link>
        </Empty>
      </div>
    );
  }

  // The manager calls back on this number: the whole of it (+7 and ten digits), or the one saved
  // in the profile as it is (an older format, a foreign number).
  const phoneOk =
    isFullPhone(form.contact_phone) || (!!user?.phone?.trim() && form.contact_phone.trim() === user.phone.trim());

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [key]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!phoneOk) {
      setError("Укажите телефон полностью: +7 и 10 цифр");
      return;
    }
    setError(null);
    setSubmitting(true);
    nonce.current ??= newNonce();
    try {
      const lines = items.map((i) => ({ variant_id: i.variantId, quantity: i.quantity }));
      const order = await api<PlacedOrder>("/orders", {
        body: {
          ...form,
          contact_email: form.contact_email || null,
          comment: form.comment || null,
          items: lines,
          request_key: requestKey(nonce.current, lines),
          // Where the order came from, for «Аналитика»: the site and the visit's first touch.
          ...orderOrigin(),
        },
      });
      clear();
      saveDraft(null);
      if (order.guest_key) rememberGuestOrder(order.id, order.guest_key);
      router.push(
        order.guest_key
          ? `/orders/${order.id}?key=${encodeURIComponent(order.guest_key)}&created=1`
          : `/account/orders/${order.id}?created=1`,
      );
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? `${err.message}. Вернитесь в корзину и проверьте количество.`
          : err instanceof Error
            ? err.message
            : String(err),
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="mb-6 font-serif text-4xl font-bold">Оформление заказа</h1>
      <div className="grid gap-8 lg:grid-cols-[1fr_380px]">
        <form onSubmit={submit} className="card space-y-4 p-6">
          {!user && sessionEnded && (
            <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm">
              Вход истёк, заказ не отправлен.{" "}
              <Link href="/login?next=/checkout" className="font-semibold text-gold hover:underline">
                Войдите снова
              </Link>
              , чтобы оформить его по вашим ценам — введённые данные сохранены.
            </div>
          )}
          {!user && !sessionEnded && (
            <div className="rounded-xl bg-cream px-4 py-3 text-sm">
              Можно без регистрации — по розничным ценам.{" "}
              <Link href="/login?next=/checkout" className="font-semibold text-gold hover:underline">
                Войдите
              </Link>
              , чтобы заказ сохранился в личном кабинете, а оптовые цены применились.
            </div>
          )}
          <h2 className="font-serif text-2xl font-semibold">Контакты</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Имя и фамилия">
              <input className="input" required value={form.contact_name} onChange={set("contact_name")} />
            </Field>
            <Field
              label="Телефон"
              hint={form.contact_phone.trim() && !phoneOk ? "Номер полностью: +7 и 10 цифр" : undefined}
            >
              <input
                className="input"
                required
                type="tel"
                aria-invalid={!!form.contact_phone.trim() && !phoneOk}
                value={form.contact_phone}
                onChange={(e) => {
                  // A message about the phone goes once the number is being fixed.
                  if (error?.startsWith("Укажите телефон")) setError(null);
                  set("contact_phone")({ target: { value: formatPhone(e.target.value) } });
                }}
                placeholder="+7 ___ ___ __ __"
              />
            </Field>
            <Field label="Email" hint={user ? undefined : "Пришлём ссылку на заказ и новости о нём"}>
              <input className="input" type="email" value={form.contact_email} onChange={set("contact_email")} />
            </Field>
          </div>
          <h2 className="pt-2 font-serif text-2xl font-semibold">Доставка</h2>
          <div className="grid gap-4 sm:grid-cols-[200px_1fr]">
            <Field label="Город">
              <input className="input" required value={form.delivery_city} onChange={set("delivery_city")} />
            </Field>
            <Field label="Адрес">
              <input
                className="input"
                required
                value={form.delivery_address}
                onChange={set("delivery_address")}
                placeholder="Улица, дом, квартира / офис"
              />
            </Field>
          </div>
          <Field label="Комментарий к заказу">
            <textarea className="input min-h-24" value={form.comment} onChange={set("comment")} />
          </Field>
          <div className="rounded-xl bg-cream px-4 py-3 text-sm text-muted">
            Онлайн-оплаты пока нет: после оформления менеджер свяжется с вами, подтвердит наличие
            и срок доставки. Оплата — по факту получения или переводом.
          </div>
          <Consent offer />
          {error && <ErrorBox>{error}</ErrorBox>}
          {quoteError && !quote && (
            <ErrorBox>
              Не удалось посчитать сумму заказа: {quoteError}.{" "}
              <button type="button" className="font-semibold underline" onClick={retry}>
                Попробовать ещё раз
              </button>
            </ErrorBox>
          )}
          <button
            className="btn btn-primary w-full"
            disabled={submitting || loading || !quote?.can_checkout}
          >
            {submitting ? "Оформляем…" : `Подтвердить заказ${quote ? ` на ${money(quote.total)}` : ""}`}
          </button>
          {quote && !quote.can_checkout && (
            <p className="text-center text-sm text-red-600">
              В корзине есть недоступные позиции —{" "}
              <Link href="/cart" className="underline">
                исправьте корзину
              </Link>
            </p>
          )}
        </form>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          {quote && <QuoteHints quote={quote} />}
          <div className="card p-5">
            <h2 className="mb-3 font-serif text-2xl font-semibold">Ваш заказ</h2>
            <ul className="space-y-2 text-sm">
              {quote?.lines.map((l) => (
                <li key={l.variant_id} className="flex justify-between gap-3">
                  <span>
                    {l.brand_name} {itemLabel(l.product_name, l.volume_ml, l.is_tester, l.option, l.is_decant)} × {l.quantity}
                  </span>
                  <span className="shrink-0 font-semibold">{money(l.line_total)}</span>
                </li>
              ))}
            </ul>
            {!!quote?.savings && quote.savings > 0 && (
              <div className="mt-3 flex justify-between text-sm text-emerald-700">
                <span>Выгода</span>
                <span>−{money(quote.savings)}</span>
              </div>
            )}
            <div className="mt-3 flex justify-between border-t border-line pt-3 text-lg font-bold">
              <span>Итого</span>
              <span>{money(quote?.total)}</span>
            </div>
            <TengeNote total={quote?.total} />
          </div>
        </aside>
      </div>
    </div>
  );
}
