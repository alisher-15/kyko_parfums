"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { AdminHeader } from "@/components/admin/AdminHeader";
import { CameraScanner } from "@/components/admin/CameraScanner";
import { ScanResultCard, type ScanResult } from "@/components/admin/ScanResultCard";
import { TrashIcon } from "@/components/icons";
import { ErrorBox, ProductImage, QuantityInput, SuccessBox } from "@/components/ui";
import { ApiError, api, newNonce, requestKey } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { readPosDraft, writePosDraft } from "@/lib/pos-draft";
import { PAYMENT_LABELS, ROLE_LABELS, TIER_LABELS, formatPhone, money, itemLabel } from "@/lib/format";
import { customerChat, phoneDigits, receiptMessage } from "@/lib/order-messages";
import { hasCyrillic, fromRussianLayout } from "@/lib/scan-code";
import { scanFeedback, unlockAudio } from "@/lib/scan-feedback";
import { useApi } from "@/lib/use-api";
import { useMedia } from "@/lib/use-media";
import { useScannerCapture } from "@/lib/use-scanner-capture";
import type {
  AdminOrder,
  AdminUser,
  Page,
  PaymentMethod,
  PriceTier,
  ShiftSummary,
  StoreQuote,
  StoreSummary,
  VariantSearchItem,
} from "@/lib/types";

interface Line {
  item: VariantSearchItem;
  quantity: number;
  discount: string; // percent, kept as typed
}

const TIERS: PriceTier[] = ["retail", "wholesale", "bulk"];

// «Показать себестоимость» is remembered in this browser; off by default, as customers may see
// the screen.
const SHOW_COST_KEY = "kyko.pos.showCost";
let showCostValue: boolean | null = null;
const showCostListeners = new Set<() => void>();

function readShowCost(): boolean {
  if (showCostValue === null) {
    try {
      showCostValue = window.localStorage.getItem(SHOW_COST_KEY) === "1";
    } catch {
      showCostValue = false;
    }
  }
  return showCostValue;
}

function subscribeShowCost(listener: () => void): () => void {
  showCostListeners.add(listener);
  return () => showCostListeners.delete(listener);
}

function setShowCost(value: boolean) {
  showCostValue = value;
  try {
    window.localStorage.setItem(SHOW_COST_KEY, value ? "1" : "0");
  } catch {
    // storage unavailable: the switch still works until the page is reloaded
  }
  showCostListeners.forEach((l) => l());
}

/** «маржа 6 000 ₸ (38%)»: what the sale leaves over the cost, and its share of the price. */
function marginText(total: number, cost: number): string {
  const margin = total - cost;
  return `маржа ${money(margin)}${total > 0 ? ` (${Math.round((margin / total) * 100)}%)` : ""}`;
}
const PAYMENTS: PaymentMethod[] = ["cash", "card", "transfer", "other"];

// The receipt being rung up survives a reload or a stray click elsewhere in this tab
// (lib/pos-draft.ts); it is dropped once the sale is recorded or the receipt is cleared. (The
// admin pages render only after the session is read, so the first render already runs in the
// browser.)
interface Draft {
  // Whose receipt it is: a draft left by another staff member in this tab is not restored.
  userId: number | null;
  lines: Line[];
  tier: PriceTier | "";
  customer: AdminUser | null;
  customerName: string;
  customerPhone: string;
  payment: PaymentMethod;
  comment: string;
  // The sale's idempotency nonce, made with the receipt's first line (see lib/pos-draft.ts).
  nonce: string | null;
}

function loadDraft(userId: number | null): Partial<Draft> {
  const draft = readPosDraft<Draft>();
  return draft.userId === userId ? draft : {};
}

function saveDraft(draft: Draft): void {
  const empty =
    !draft.lines.length &&
    !draft.tier &&
    !draft.customer &&
    !draft.customerName &&
    !draft.customerPhone &&
    draft.payment === "cash" &&
    !draft.comment;
  writePosDraft(empty ? null : draft);
}

export default function PosPage() {
  const userId = useAuth().user?.id ?? null;
  const [draft] = useState(() => loadDraft(userId));
  const [lines, setLines] = useState<Line[]>(() => (Array.isArray(draft.lines) ? draft.lines : []));
  const [tier, setTier] = useState<PriceTier | "">(draft.tier ?? "");
  const [customer, setCustomer] = useState<AdminUser | null>(draft.customer ?? null);
  const [customerName, setCustomerName] = useState(draft.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(draft.customerPhone ?? "");
  const [payment, setPayment] = useState<PaymentMethod>(draft.payment ?? "cash");
  const [comment, setComment] = useState(draft.comment ?? "");
  // The quote with the receipt it was made for: until the quote of the receipt as it is now
  // comes back, the totals are dimmed and the sale can't be recorded.
  const [quoted, setQuoted] = useState<{ key: string; quote: StoreQuote } | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<AdminOrder | null>(null);
  // Cash: what the buyer handed over, to show the change (nothing is sent to the server).
  const [received, setReceived] = useState("");
  const [shift, setShift] = useState(false);
  // The cost and margin are the owner's: a cashier's till gets no cost from the API either.
  const owner = useAuth().user?.role === "admin";
  const showCost = useSyncExternalStore(subscribeShowCost, readShowCost, () => false) && owner;
  const searchRef = useRef<HTMLInputElement>(null);
  // The latest receipt right away: scans can come faster than re-renders.
  const linesRef = useRef<Line[]>(lines);
  // One sale's key, made with the receipt's first line and kept in the draft, so a reload or a
  // duplicated tab can't record the same receipt twice; renewed once the receipt is cleared.
  const nonce = useRef<string | null>(typeof draft.nonce === "string" ? draft.nonce : null);

  useEffect(() => {
    if (lines.length) nonce.current ??= newNonce();
    saveDraft({
      userId,
      lines,
      tier,
      customer,
      customerName,
      customerPhone,
      payment,
      comment,
      nonce: nonce.current,
    });
  }, [userId, lines, tier, customer, customerName, customerPhone, payment, comment]);

  const payload = {
    items: lines.map((l) => ({
      variant_id: l.item.variant_id,
      quantity: l.quantity,
      discount_percent: Number(l.discount.replace(",", ".")) || 0,
    })),
    price_tier: tier || null,
    customer_id: customer?.id ?? null,
    customer_name: customer ? null : customerName,
    customer_phone: customer ? null : customerPhone,
    payment_method: payment,
    comment,
  };
  const quoteKey = JSON.stringify([payload.items, payload.price_tier, payload.customer_id]);
  const quote = quoted?.quote ?? null;
  const fresh = quoted?.key === quoteKey;

  // Server-side pricing of the draft receipt (debounced).
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const [items, price_tier, customer_id] = JSON.parse(quoteKey);
      api<StoreQuote>("/admin/store/quote", { body: { items, price_tier, customer_id } })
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

  const commit = (next: Line[]) => {
    linesRef.current = next;
    setLines(next);
  };

  const focusSearch = () => {
    // On phones focusing the field would pop up the keyboard over the receipt.
    if (!window.matchMedia("(pointer: coarse)").matches) searchRef.current?.focus();
  };

  const add = (item: VariantSearchItem) => {
    setDone(null);
    const prev = linesRef.current;
    const existing = prev.find((l) => l.item.variant_id === item.variant_id);
    commit(
      existing
        ? prev.map((l) =>
            l === existing ? { ...l, quantity: Math.min(l.quantity + 1, Math.max(item.stock, 1)) } : l,
          )
        : [...prev, { item, quantity: 1, discount: "" }],
    );
    focusSearch();
  };

  const update = (variantId: number, patch: Partial<Line>) =>
    commit(linesRef.current.map((l) => (l.item.variant_id === variantId ? { ...l, ...patch } : l)));

  const remove = (variantId: number) =>
    commit(linesRef.current.filter((l) => l.item.variant_id !== variantId));

  /** A scanned product goes to the receipt; the result offers −/+ and undo. */
  const scanned = (item: VariantSearchItem): ScanResult => {
    const name = `${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`;
    const before = linesRef.current.find((l) => l.item.variant_id === item.variant_id)?.quantity ?? 0;
    if (before >= item.stock) {
      return item.stock > 0
        ? { ok: false, title: `Больше нет на складе: ${name}`, detail: `На складе ${item.stock} шт., все уже в чеке` }
        : { ok: false, title: `Нет на складе: ${name}` };
    }
    add(item);
    return {
      ok: true,
      title: name,
      detail: "Добавлено в чек",
      quantity: {
        label: "В чеке, шт.",
        value: before + 1,
        min: 1,
        max: item.stock,
        set: async (n) => {
          update(item.variant_id, { quantity: n });
          return n;
        },
      },
      undo: async () => {
        if (before > 0) update(item.variant_id, { quantity: before });
        else remove(item.variant_id);
      },
    };
  };

  // «В чек» on a scan's summary opens the till as /admin/pos?variant=ID: that volume goes to the
  // receipt once, and the address loses the parameter so a reload doesn't add it again.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const params = new URLSearchParams(window.location.search);
    const id = Number(params.get("variant"));
    if (!Number.isInteger(id) || id <= 0) return;
    window.history.replaceState(null, "", window.location.pathname);
    api<VariantSearchItem>(`/admin/store/variants/${id}`)
      .then((item) => {
        const name = `${item.brand_name} ${itemLabel(item.product_name, item.volume_ml, item.is_tester, item.option, item.is_decant)}`;
        if (!item.is_active) setError(`Объём скрыт, его нельзя продать: ${name}`);
        else if (item.stock <= 0) setError(`Нет на складе: ${name}`);
        else add(item);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on opening the till
  }, []);

  const reset = () => {
    nonce.current = null;
    commit([]);
    setTier("");
    setCustomer(null);
    setCustomerName("");
    setCustomerPhone("");
    setPayment("cash");
    setReceived("");
    setComment("");
    setError(null);
    focusSearch();
  };

  const submit = async () => {
    if (!quote || !fresh) return;
    // Made with the first line (the draft effect); here too in case that hasn't run yet.
    nonce.current ??= newNonce();
    setBusy(true);
    setError(null);
    try {
      const order = await api<AdminOrder>("/admin/store/sales", {
        body: {
          ...payload,
          // The sum on the button: a receipt that came to another total is refused, not recorded.
          expected_total: quote.total,
          request_key: requestKey(nonce.current, quoteKey),
        },
      });
      setDone(order);
      reset();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const quoteLine = new Map(quote?.lines.map((l) => [l.variant_id, l]));
  const maxDiscount = quote?.max_discount_percent ?? 0;
  // «Показать себестоимость»: the margin of the lines whose cost is known.
  const costed = quote?.lines.filter((l) => l.cost_price !== null) ?? [];
  const costedCost = costed.reduce((s, l) => s + (l.cost_price ?? 0) * l.quantity, 0);
  const costedTotal = costed.reduce((s, l) => s + l.line_total, 0);
  const uncosted = (quote?.lines.length ?? 0) - costed.length;

  return (
    <>
      <AdminHeader
        title="Касса"
        actions={
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setShift(!shift)}>
            {shift ? "Скрыть итоги смены" : "Итоги смены"}
          </button>
        }
      />
      {shift && <ShiftPanel owner={owner} />}
      {done && (
        <div className="mb-4">
          <SuccessBox>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Продажа № {done.id} проведена на {money(done.total_amount)}
                {done.payment_method ? ` · ${PAYMENT_LABELS[done.payment_method]}` : ""}. Остатки
                списаны.
              </span>
              <span className="flex flex-wrap items-center gap-3">
                {phoneDigits(done.contact_phone) && (
                  <a
                    href={customerChat(phoneDigits(done.contact_phone)!, receiptMessage(done))}
                    target="_blank"
                    rel="noopener"
                    className="btn btn-sm bg-[#0f7b3f] text-white hover:bg-[#0b6532]"
                  >
                    Отправить чек в WhatsApp
                  </a>
                )}
                <Link href={`/admin/orders/${done.id}`} className="font-semibold underline">
                  Открыть продажу
                </Link>
              </span>
            </div>
          </SuccessBox>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          <ProductSearch inputRef={searchRef} onPick={add} onScanned={scanned} />

          <div className="card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-serif text-2xl font-semibold">Чек</h2>
              <div className="flex items-center gap-4">
                {owner && (
                  <label className="flex items-center gap-1.5 text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={showCost}
                      onChange={(e) => setShowCost(e.target.checked)}
                    />
                    Показать себестоимость
                  </label>
                )}
                {lines.length > 0 && (
                  <button
                    className="text-xs text-muted hover:text-red-600"
                    onClick={() => {
                      if (confirm("Очистить чек? Товары, покупатель, скидки и комментарий будут убраны.")) reset();
                    }}
                  >
                    Очистить
                  </button>
                )}
              </div>
            </div>
            {lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted">
                Найдите товар по названию или отсканируйте штрихкод — он появится здесь.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {lines.map((l) => {
                  const q = quoteLine.get(l.item.variant_id);
                  const discount = Number(l.discount.replace(",", ".")) || 0;
                  return (
                    <li key={l.item.variant_id} className="flex flex-wrap gap-3 py-3">
                      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-white">
                        <ProductImage
                          src={l.item.image_url}
                          alt={l.item.product_name}
                          seed={l.item.product_id}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-muted">{l.item.brand_name}</div>
                        <div className="font-semibold">
                          {itemLabel(l.item.product_name, l.item.volume_ml, l.item.is_tester, l.item.option, l.item.is_decant)}
                        </div>
                        <div className={`text-xs ${q && !q.available ? "text-red-600" : "text-muted"}`}>
                          На складе: {q?.stock ?? l.item.stock} шт.
                          {l.item.sku ? ` · ${l.item.sku}` : ""}
                        </div>
                        {showCost && q && (
                          <div
                            className={`text-xs ${
                              q.cost_price !== null && q.line_total < q.cost_price * q.quantity
                                ? "text-red-600"
                                : "text-muted"
                            }`}
                          >
                            {q.cost_price === null
                              ? "Себестоимость не указана"
                              : `Себестоимость ${money(q.cost_price)} · ${marginText(
                                  q.line_total,
                                  q.cost_price * q.quantity,
                                )}`}
                          </div>
                        )}
                      </div>
                      <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
                        <QuantityInput
                          value={l.quantity}
                          max={Math.max(q?.stock ?? l.item.stock, 1)}
                          onChange={(quantity) => update(l.item.variant_id, { quantity })}
                        />
                        <label className="flex items-center gap-1 text-xs text-muted">
                          Скидка
                          <input
                            className={`input w-16 px-2 py-1 text-right ${
                              discount > maxDiscount ? "border-red-400" : ""
                            }`}
                            inputMode="decimal"
                            placeholder="0"
                            value={l.discount}
                            onChange={(e) =>
                              update(l.item.variant_id, {
                                discount: e.target.value.replace(/[^\d.,]/g, ""),
                              })
                            }
                          />
                          %
                        </label>
                        <div className="ml-auto min-w-24 text-right">
                          <div className="font-bold">{money(q?.line_total)}</div>
                          {q && q.unit_price < q.list_price && (
                            <div className="text-xs text-muted line-through">
                              {money(q.list_price * q.quantity)}
                            </div>
                          )}
                          {q?.promotion_title && (
                            <div className="text-[11px] font-semibold text-gold">
                              Акция «{q.promotion_title}»
                            </div>
                          )}
                          <div className="text-[11px] text-muted">
                            {money(q?.unit_price)} × {l.quantity}
                          </div>
                        </div>
                        <button
                          className="text-muted hover:text-red-600"
                          onClick={() => remove(l.item.variant_id)}
                          aria-label="Убрать из чека"
                        >
                          <TrashIcon width={16} height={16} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <aside aria-label="Чек" className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          <CustomerPicker customer={customer} onChange={setCustomer} />
          {!customer && (
            <div className="card grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-1">
              <label className="block">
                <span className="label">Имя покупателя (необязательно)</span>
                <input
                  className="input"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </label>
              <label className="block">
                <span className="label">Телефон (необязательно)</span>
                <input
                  className="input"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(formatPhone(e.target.value))}
                />
              </label>
            </div>
          )}

          <div className="card space-y-4 p-4">
            <div>
              <span className="label">Цена</span>
              <div className="flex flex-wrap gap-1.5">
                <Choice active={tier === ""} onClick={() => setTier("")}>
                  Авто{quote && tier === "" ? ` (${TIER_LABELS[quote.price_tier].toLowerCase()})` : ""}
                </Choice>
                {/* A level above the customer's own is a discount past the cap: the owner's call
                    («Авто» is the customer's level). */}
                {TIERS.filter((t) => owner || t === "retail").map((t) => (
                  <Choice key={t} active={tier === t} onClick={() => setTier(t)}>
                    {t === "retail" ? "Розница" : t === "wholesale" ? "Опт" : "Кр. опт"}
                  </Choice>
                ))}
              </div>
            </div>
            <div>
              <span className="label">Оплата</span>
              <div className="flex flex-wrap gap-1.5">
                {PAYMENTS.map((p) => (
                  <Choice key={p} active={payment === p} onClick={() => setPayment(p)}>
                    {PAYMENT_LABELS[p]}
                  </Choice>
                ))}
              </div>
            </div>
            <DiscountAll
              max={maxDiscount}
              disabled={lines.length === 0}
              onApply={(d) => commit(linesRef.current.map((l) => ({ ...l, discount: d })))}
            />
            <label className="block">
              <span className="label">Комментарий</span>
              <input className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
            </label>
          </div>

          <div className={`card p-4 transition-opacity ${fresh || lines.length === 0 ? "" : "opacity-60"}`}>
            <div className="flex justify-between text-sm">
              <span className="text-muted">По прайсу</span>
              <span>{money(quote?.subtotal ?? 0)}</span>
            </div>
            {!!quote?.discount_total && (
              <div className="mt-1 flex justify-between text-sm text-emerald-700">
                <span>Скидка</span>
                <span>−{money(quote.discount_total)}</span>
              </div>
            )}
            <div className="mt-3 flex justify-between border-t border-line pt-3 text-xl font-bold">
              <span>К оплате</span>
              <span>{money(quote?.total ?? 0)}</span>
            </div>
            {payment === "cash" && lines.length > 0 && (
              <CashChange total={quote?.total ?? 0} received={received} onReceived={setReceived} />
            )}
            {showCost && costed.length > 0 && (
              <div className="mt-2 text-right text-xs text-muted">
                Себестоимость {money(costedCost)} · {marginText(costedTotal, costedCost)}
                {uncosted > 0 && ` · у ${uncosted} поз. нет себестоимости`}
              </div>
            )}
            {quote && quote.errors.length > 0 && lines.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm text-red-600">
                {quote.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            {(error || quoteError) && (
              <div className="mt-3 space-y-2">
                {error && <ErrorBox>{error}</ErrorBox>}
                {quoteError && <ErrorBox>Не удалось посчитать чек: {quoteError}</ErrorBox>}
              </div>
            )}
            <button
              className="btn btn-primary mt-4 w-full py-3 text-base"
              disabled={busy || !fresh || !quote?.can_submit || lines.length === 0}
              onClick={submit}
            >
              {busy ? "Проводим…" : `Провести продажу${quote?.total ? ` · ${money(quote.total)}` : ""}`}
            </button>
            <p className="mt-2 text-center text-xs text-muted">
              Остатки спишутся сразу. Фискальный чек пробейте на кассе.
            </p>
          </div>
        </aside>
      </div>
    </>
  );
}

/** Cash: «Получено» → «Сдача», worked out here only (the sale records the total). */
function CashChange({
  total,
  received,
  onReceived,
}: {
  total: number;
  received: string;
  onReceived: (v: string) => void;
}) {
  const got = Number(received.replace(/\s/g, "").replace(",", "."));
  const known = received.trim() !== "" && Number.isFinite(got);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm">
      <label className="flex items-center gap-2">
        <span className="text-muted">Получено</span>
        <input
          className="input w-32 py-1"
          inputMode="decimal"
          aria-label="Получено наличными"
          value={received}
          onChange={(e) => onReceived(e.target.value)}
        />
      </label>
      {known && (
        <span className={`font-semibold ${got < total ? "text-red-600" : ""}`}>
          {got < total ? `Не хватает ${money(total - got)}` : `Сдача ${money(got - total)}`}
        </span>
      )}
    </div>
  );
}

/** «Итоги смены»: the day's store sales and the refunds given that day (site orders' too: a
 * parcel brought back is paid from the drawer) by payment method; the owner also sees
 * everyone's (GET /admin/store/summary). */
function ShiftPanel({ owner }: { owner: boolean }) {
  const [day, setDay] = useState("");
  const { data, error, reload } = useApi<StoreSummary>("/admin/store/summary", {
    query: { date: day || undefined },
  });
  return (
    <div className="card mb-4 space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-2xl font-semibold">Итоги смены</h2>
        <div className="flex items-center gap-2">
          <input
            type="date"
            className="input w-auto py-1"
            aria-label="День"
            value={day || data?.date || ""}
            onChange={(e) => setDay(e.target.value)}
          />
          <button type="button" className="btn btn-outline btn-sm" onClick={reload}>
            Обновить
          </button>
        </div>
      </div>
      {error && <ErrorBox>{error.message}</ErrorBox>}
      {data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <ShiftTable title={owner ? "Мои продажи" : "Ваши продажи"} summary={data.mine} />
          {data.everyone && <ShiftTable title="Все кассиры" summary={data.everyone} />}
        </div>
      )}
    </div>
  );
}

function ShiftTable({ title, summary }: { title: string; summary: ShiftSummary }) {
  return (
    <div>
      <div className="mb-2 font-semibold">
        {title} · {summary.sales} прод.
      </div>
      {summary.by_payment.length === 0 ? (
        <p className="text-sm text-muted">Продаж и возвратов нет</p>
      ) : (
        <table className="table-base">
          <thead>
            <tr>
              <th>Оплата</th>
              <th className="text-right">Продажи</th>
              <th className="text-right">Возвраты</th>
              <th className="text-right">Итого</th>
            </tr>
          </thead>
          <tbody>
            {summary.by_payment.map((p) => (
              <tr key={p.method ?? "none"}>
                <td>{p.method ? PAYMENT_LABELS[p.method] : "Не указано"}</td>
                <td className="text-right">{money(p.sales_total)}</td>
                <td className="text-right text-red-600">{p.refunds_total ? `−${money(p.refunds_total)}` : "—"}</td>
                <td className="text-right font-semibold">{money(p.net_total)}</td>
              </tr>
            ))}
            <tr>
              <td className="font-semibold">Всего</td>
              <td className="text-right">{money(summary.sales_total)}</td>
              <td className="text-right text-red-600">
                {summary.refunds_total ? `−${money(summary.refunds_total)}` : "—"}
              </td>
              <td className="text-right font-bold">{money(summary.net_total)}</td>
            </tr>
          </tbody>
        </table>
      )}
      {(summary.online_refunds_total ?? 0) > 0 && (
        <p className="mt-1 text-xs text-muted">
          В возвратах — {money(summary.online_refunds_total ?? 0)} по заказам с сайта и из
          приложения ({summary.online_refunds} шт.)
        </p>
      )}
    </div>
  );
}

function Choice({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-3 py-1.5 text-sm ${
        active ? "border-ink bg-ink text-white" : "border-line bg-white hover:border-ink"
      }`}
    >
      {children}
    </button>
  );
}

/** Search by name/brand, or scan a barcode: the scanner types the code and presses Enter, or use
 * the phone camera (on phones it comes first). A scanned product goes straight to the receipt. */
function ProductSearch({
  inputRef,
  onPick,
  onScanned,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (item: VariantSearchItem) => void;
  onScanned: (item: VariantSearchItem) => ScanResult;
}) {
  const phone = useMedia("(pointer: coarse)");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<VariantSearchItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [scanResult, setScanResult] = useState<{ seq: number; value: ScanResult } | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!term) {
        setResults([]);
        return;
      }
      api<VariantSearchItem[]>("/admin/store/variants", { query: { q: term } })
        .then((r) => {
          if (!cancelled) {
            setResults(r);
            setError(null);
          }
        })
        .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q]);

  const pick = (item: VariantSearchItem) => {
    onPick(item);
    setQ("");
    setResults([]);
  };

  /** A barcode first (also as typed in the Russian layout); otherwise a name search that takes a
   * single hit. */
  const findAndAdd = async (term: string): Promise<ScanResult> => {
    const code = term.replace(/\s+/g, "");
    const codes = hasCyrillic(code) ? [code, fromRussianLayout(code)] : [code];
    for (const c of codes) {
      try {
        const item = await api<VariantSearchItem>(`/admin/barcodes/${encodeURIComponent(c)}`);
        setQ("");
        setResults([]);
        return onScanned(item);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
    }
    const found = await api<VariantSearchItem[]>("/admin/store/variants", { query: { q: term } });
    if (found.length === 1) {
      setQ("");
      setResults([]);
      return onScanned(found[0]);
    }
    setResults(found);
    return found.length
      ? { ok: false, title: "Найдено несколько товаров", detail: "Выберите нужный в списке" }
      : { ok: false, title: `Не найдено: ${term}` };
  };

  /** Run a scan and keep its result under the field (also after the camera is closed). */
  const scan = async (term: string): Promise<ScanResult> => {
    let res: ScanResult;
    try {
      res = await findAndAdd(term);
    } catch (e) {
      res = { ok: false, title: e instanceof Error ? e.message : String(e) };
    }
    seq.current += 1;
    setScanResult({ seq: seq.current, value: res });
    return res;
  };

  const onKeyDown = async (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    scanFeedback((await scan(term)).ok);
  };

  // A scanner typing anywhere on the page (a discount, the customer's name…) adds to the receipt.
  useScannerCapture(
    (code) => {
      void scan(code).then((res) => scanFeedback(res.ok));
      if (!phone) inputRef.current?.focus();
    },
    { enabled: !camera, ownInput: inputRef },
  );

  const openCamera = () => {
    unlockAudio();
    setCamera(true);
  };

  return (
    <div className="card space-y-2 p-4">
      <span className="label">Товар</span>
      {phone && (
        <button type="button" className="btn btn-primary w-full py-4 text-base" onClick={openCamera}>
          Сканировать камерой
        </button>
      )}
      <div className="flex gap-2">
        <input
          ref={inputRef}
          autoFocus={!phone}
          className="input py-3 text-base"
          placeholder={phone ? "или название, бренд, штрихкод" : "Название, бренд или штрихкод"}
          aria-label="Название, бренд или штрихкод"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          enterKeyHint="search"
        />
        {!phone && (
          <button type="button" className="btn btn-outline shrink-0" onClick={openCamera}>
            Камера
          </button>
        )}
      </div>
      {scanResult && <ScanResultCard key={scanResult.seq} result={scanResult.value} />}
      {camera && (
        <CameraScanner
          title="Касса"
          onScan={scan}
          onClose={() => {
            setCamera(false);
            if (!phone) inputRef.current?.focus();
          }}
        />
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {q.trim() && results.length === 0 && !error && (
        <p className="mt-3 text-sm text-muted">Ничего не найдено</p>
      )}
      {results.length > 0 && (
        <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
          {results.map((r) => (
            <li key={r.variant_id}>
              <button
                type="button"
                onClick={() => pick(r)}
                disabled={r.stock <= 0}
                className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-cream disabled:opacity-50"
              >
                <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-white">
                  <ProductImage src={r.image_url} alt={r.product_name} seed={r.product_id} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">
                    {r.brand_name} {itemLabel(r.product_name, r.volume_ml, r.is_tester, r.option, r.is_decant)}
                  </div>
                  <div className="text-xs text-muted">
                    {r.stock > 0 ? `${r.stock} шт.` : "нет на складе"}
                    {r.sku ? ` · ${r.sku}` : ""}
                    {!r.product_active ? " · скрыт на сайте" : ""}
                  </div>
                </div>
                <div className="text-right text-xs">
                  <div className="font-semibold">{money(r.retail_price)}</div>
                  {r.wholesale_price !== null && (
                    <div className="text-muted">опт {money(r.wholesale_price)}</div>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CustomerPicker({
  customer,
  onChange,
}: {
  customer: AdminUser | null;
  onChange: (u: AdminUser | null) => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<AdminUser[]>([]);

  useEffect(() => {
    const term = q.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      // The server finds a customer from 3 characters on (a cashier gets no list of everyone).
      if (term.length < 3) {
        setResults([]);
        return;
      }
      api<Page<AdminUser>>("/admin/users", { query: { q: term, page_size: 6 } })
        .then((r) => !cancelled && setResults(r.items))
        .catch(() => !cancelled && setResults([]));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q]);

  if (customer) {
    return (
      <div className="card flex items-start justify-between gap-3 p-4">
        <div>
          <span className="label">Покупатель</span>
          <div className="font-semibold">{customer.full_name ?? customer.email}</div>
          <div className="text-xs text-muted">
            {customer.email}
            {customer.phone ? ` · ${customer.phone}` : ""}
          </div>
          <span className="chip mt-1">{ROLE_LABELS[customer.role]}</span>
        </div>
        <button className="text-xs text-muted hover:text-ink" onClick={() => onChange(null)}>
          Убрать
        </button>
      </div>
    );
  }

  return (
    <div className="card p-4">
      <label className="block">
        <span className="label">Покупатель — найти клиента</span>
        <input
          className="input"
          placeholder="Телефон, email, имя или компания"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      </label>
      <p className="mt-1 text-xs text-muted">
        Необязательно. Для оптового клиента подставится его цена, продажа попадёт в его историю.
      </p>
      {results.length > 0 && (
        <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
          {results.map((u) => (
            <li key={u.id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm hover:bg-cream"
                onClick={() => {
                  onChange(u);
                  setQ("");
                  setResults([]);
                }}
              >
                <div className="font-semibold">{u.full_name ?? u.email}</div>
                <div className="text-xs text-muted">
                  {u.email}
                  {u.phone ? ` · ${u.phone}` : ""} · {ROLE_LABELS[u.role]}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DiscountAll({
  max,
  disabled,
  onApply,
}: {
  max: number;
  disabled: boolean;
  onApply: (d: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <div>
      <span className="label">Скидка на весь чек (до {max}%)</span>
      <div className="flex gap-2">
        <input
          className="input"
          inputMode="decimal"
          placeholder="0"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^\d.,]/g, ""))}
        />
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={disabled}
          onClick={() => onApply(value)}
        >
          Применить
        </button>
      </div>
    </div>
  );
}
