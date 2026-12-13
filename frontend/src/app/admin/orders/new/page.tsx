"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { CustomerPicker } from "@/components/admin/CustomerPicker";
import { VariantPicker } from "@/components/admin/VariantPicker";
import { TrashIcon } from "@/components/icons";
import { ErrorBox, QuantityInput } from "@/components/ui";
import { ApiError, api, newNonce, requestKey } from "@/lib/api";
import { ROLE_LABELS, TAKEN_VIA_LABELS, TIER_LABELS, itemLabel, money } from "@/lib/format";
import { MAX_LINE_QTY } from "@/lib/order-edit";
import { useOrdersListHref } from "@/lib/orders-list";
import type { AdminOrder, AdminUser, Quote, TakenVia, VariantSearchItem } from "@/lib/types";

const VIA: TakenVia[] = ["whatsapp", "instagram", "phone", "other"];

interface Line {
  item: VariantSearchItem;
  quantity: number;
}

/**
 * «Новый заказ»: an order a customer made in WhatsApp, Instagram or by phone, entered by the owner
 * or a cashier (POST /admin/orders). The server prices it as the customer's own checkout would
 * (their role, today's promotions; a guest pays retail) and takes the stock the same way: what the
 * shop lacks goes into a backorder. The order starts «Новый», like a site order; payment is marked
 * on its page.
 */
export default function NewOrderPage() {
  const router = useRouter();
  const listHref = useOrdersListHref();
  const [customer, setCustomer] = useState<AdminUser | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [via, setVia] = useState<TakenVia>("whatsapp");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [quoted, setQuoted] = useState<{ key: string; quote: Quote } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  // Bumped to ask for the prices again with the form unchanged: after the server refused the order
  // (the sum or the range changed meanwhile) and by «Повторить» when the quote failed.
  const [requote, setRequote] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // This form's order: a retry after a lost answer sends the same key, and the server places the
  // order once (`request_key`).
  const nonce = useRef<string | null>(null);

  const items = lines.map((l) => ({ variant_id: l.item.variant_id, quantity: l.quantity }));
  const quoteKey = JSON.stringify([customer?.id ?? null, items, requote]);
  const quote = quoted?.quote ?? null;
  const fresh = quoted?.key === quoteKey;

  // The customer's prices, worked out by the server (debounced).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const [customer_id, its] = JSON.parse(quoteKey);
      setQuoteError(null);
      api<Quote>("/admin/orders/quote", { body: { customer_id, items: its } })
        .then((q) => {
          if (cancelled) return;
          setQuoted({ key: quoteKey, quote: q });
          setQuoteError(null);
        })
        .catch((e: unknown) => !cancelled && setQuoteError(e instanceof Error ? e.message : String(e)));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [quoteKey]);

  const add = (item: VariantSearchItem) => {
    setLines((prev) =>
      prev.some((l) => l.item.variant_id === item.variant_id)
        ? prev.map((l) =>
            l.item.variant_id === item.variant_id
              ? { ...l, quantity: Math.min(l.quantity + 1, MAX_LINE_QTY) }
              : l,
          )
        : [...prev, { item, quantity: 1 }],
    );
  };

  const priced = new Map(quote?.lines.map((l) => [l.variant_id, l]));
  const unavailable = new Set(fresh ? quote?.unavailable_variant_ids : []);
  const guestOk = !!customer || (name.trim() !== "" && phone.replace(/\D/g, "").length >= 10);
  const canSubmit = lines.length > 0 && fresh && !!quote && unavailable.size === 0 && guestOk && !busy;

  const submit = async () => {
    if (!quote || !canSubmit) return;
    nonce.current ??= newNonce();
    const body = {
      customer_id: customer?.id ?? null,
      contact_name: name.trim() || null,
      contact_phone: phone.trim() || null,
      delivery_city: city.trim() || null,
      delivery_address: address.trim() || null,
      items,
      taken_via: via,
      admin_note: note.trim() || null,
    };
    setBusy(true);
    setError(null);
    try {
      const order = await api<AdminOrder>("/admin/orders", {
        body: {
          ...body,
          // The sum shown: an order that came to another total is refused, not placed.
          expected_total: quote.total,
          request_key: requestKey(nonce.current, body),
        },
      });
      router.push(`/admin/orders/${order.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
      // The sum changed or a volume left the range while the form was open: the shown prices are
      // old. Ask again, so the button waits for the new ones and the next press can go through.
      if (e instanceof ApiError && e.status === 409) setRequote((n) => n + 1);
    }
  };

  return (
    <div className="space-y-4">
      <Link href={listHref} className="text-sm text-muted hover:text-ink">
        ← Все заказы
      </Link>
      <AdminHeader title="Новый заказ" />
      <p className="text-sm text-muted">
        Заказ, который покупатель сделал в WhatsApp, Instagram или по телефону. Цены считаются как
        при заказе на сайте: по уровню покупателя и идущим акциям, без регистрации — розница. Чего
        нет на складе, уйдёт под заказ. Оплату отметьте на странице заказа, когда покупатель заплатит.
      </p>

      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          <div className="card space-y-3 p-4">
            <span className="label">Откуда заказ</span>
            <div className="flex flex-wrap gap-1.5">
              {VIA.map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={via === v}
                  onClick={() => setVia(v)}
                  className={`rounded-full border px-3 py-1.5 text-sm ${
                    via === v ? "border-ink bg-ink text-white" : "border-line bg-white hover:border-ink"
                  }`}
                >
                  {TAKEN_VIA_LABELS[v]}
                </button>
              ))}
            </div>
          </div>

          <CustomerPicker
            customer={customer}
            onChange={setCustomer}
            customersOnly
            hint="Найдите покупателя с аккаунтом: заказ попадёт в его кабинет, оптовику — его цены. Без аккаунта впишите имя и телефон ниже."
          />
          <div className="card grid gap-3 p-4 sm:grid-cols-2">
            <label className="block">
              <span className="label">Имя{customer ? " (если другое)" : ""}</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Телефон{customer ? " (если другой)" : ""}</span>
              <input
                className="input"
                type="tel"
                placeholder="+7 700 123 45 67"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="label">Город</span>
              <input className="input" value={city} onChange={(e) => setCity(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Адрес доставки</span>
              <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
            </label>
          </div>

          <div className="card space-y-3 p-4">
            <span className="label">Товары</span>
            <VariantPicker onPick={add} placeholder="Название, бренд, артикул или штрихкод" />
            {lines.length === 0 ? (
              <p className="text-sm text-muted">Добавьте товары из поиска.</p>
            ) : (
              <ul className="divide-y divide-line">
                {lines.map((l) => {
                  const p = priced.get(l.item.variant_id);
                  const short = l.quantity - Math.max(l.item.stock, 0);
                  return (
                    <li key={l.item.variant_id} className="flex flex-wrap items-center gap-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-muted">{l.item.brand_name}</div>
                        <div className="font-semibold">
                          {itemLabel(
                            l.item.product_name,
                            l.item.volume_ml,
                            l.item.is_tester,
                            l.item.option,
                            l.item.is_decant,
                          )}
                        </div>
                        <div className="text-xs text-muted">
                          {p ? `${money(p.unit_price)} за шт.` : "…"}
                          {p?.promotion_title ? ` · акция «${p.promotion_title}»` : ""}
                          {short > 0 && (
                            <span className="text-amber-700">
                              {" "}
                              · на складе {Math.max(l.item.stock, 0)} шт., {short} уйдёт под заказ
                            </span>
                          )}
                        </div>
                        {unavailable.has(l.item.variant_id) && (
                          <div className="text-xs text-red-600">
                            Не продаётся на сайте — уберите из заказа
                          </div>
                        )}
                      </div>
                      <QuantityInput
                        value={l.quantity}
                        max={MAX_LINE_QTY}
                        onChange={(q) =>
                          setLines((prev) =>
                            prev.map((x) => (x.item.variant_id === l.item.variant_id ? { ...x, quantity: q } : x)),
                          )
                        }
                      />
                      <span className="w-24 text-right font-semibold">{p ? money(p.line_total) : ""}</span>
                      <button
                        type="button"
                        aria-label="Убрать"
                        className="text-muted hover:text-red-600"
                        onClick={() => setLines((prev) => prev.filter((x) => x !== l))}
                      >
                        <TrashIcon />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <label className="card block p-4">
            <span className="label">Заметка менеджера (покупатель её не видит)</span>
            <textarea
              className="input min-h-20"
              placeholder="Оплатит Kaspi, доставка завтра после 18:00…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        </div>

        <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <div className={`card space-y-2 p-4 ${fresh || lines.length === 0 ? "" : "opacity-60"}`}>
            {customer && (
              <div className="text-sm text-muted">
                {customer.full_name ?? customer.email} · {ROLE_LABELS[customer.role]}
              </div>
            )}
            {quote?.price_tier && (
              <div className="text-sm text-muted">Цены: {TIER_LABELS[quote.price_tier]}</div>
            )}
            {!!quote?.savings && (
              <div className="flex justify-between text-sm text-emerald-700">
                <span>Скидка от розницы</span>
                <span>−{money(quote.savings)}</span>
              </div>
            )}
            <div className="flex justify-between text-lg font-bold">
              <span>Итого</span>
              <span>{money(quote?.total ?? 0)}</span>
            </div>
            {!guestOk && lines.length > 0 && (
              <p className="text-xs text-muted">Выберите покупателя или впишите имя и телефон полностью.</p>
            )}
            <button type="button" className="btn btn-primary w-full" disabled={!canSubmit} onClick={submit}>
              {busy ? "Оформляем…" : "Оформить заказ"}
            </button>
          </div>
          {quoteError && (
            <ErrorBox>
              Цены не посчитались: {quoteError}{" "}
              <button type="button" className="font-semibold underline" onClick={() => setRequote((n) => n + 1)}>
                Повторить
              </button>
            </ErrorBox>
          )}
          {error && <ErrorBox>{error}</ErrorBox>}
        </div>
      </div>
    </div>
  );
}
