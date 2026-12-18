import { PAYMENT_LABELS, itemLabel, tenge } from "./format";
import type { PaymentMethod } from "./types";

/**
 * Writing to an order's customer from the admin panel: WhatsApp with a ready message, or a call.
 * Kazakhstan numbers in any form («8 701…», «+7 701…», «701…») become 7XXXXXXXXXX. The same on
 * the website and in the app.
 */
export function phoneDigits(phone: string | null | undefined): string | null {
  let digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("8")) digits = `7${digits.slice(1)}`;
  if (digits.length === 10) digits = `7${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

/** A chat with the customer, the message typed in (none: an empty chat). */
export function customerChat(digits: string, text?: string): string {
  return text
    ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}`
    : `https://wa.me/${digits}`;
}

export interface OrderForMessage {
  id: number;
  contact_name: string | null;
  net_total: number;
  delivery_city: string | null;
  delivery_address: string | null;
}

/** Ready messages for the usual moments of an order; the owner edits them in WhatsApp. */
export function orderMessages(o: OrderForMessage): { label: string; text: string }[] {
  const name = o.contact_name?.trim().split(/\s+/)[0];
  const hello = name ? `Здравствуйте, ${name}!` : "Здравствуйте!";
  const where = [o.delivery_city, o.delivery_address].filter(Boolean).join(", ");
  return [
    {
      label: "Заказ принят",
      text: `${hello} Это Kyko. Получили ваш заказ № ${o.id} на ${tenge(o.net_total)}. Подтверждаем наличие и срок — скоро напишем.`,
    },
    {
      label: "Заказ собран",
      text: `${hello} Ваш заказ № ${o.id} собран.${where ? ` Доставим по адресу: ${where}.` : ""} Когда вам удобно его получить?`,
    },
    {
      label: "Заказ отправлен",
      text: `${hello} Ваш заказ № ${o.id} передан в доставку. Если будут вопросы — пишите сюда.`,
    },
    { label: "Свой текст", text: `${hello} Это Kyko, по вашему заказу № ${o.id}.` },
  ];
}

export interface ReceiptForMessage {
  id: number;
  contact_name: string | null;
  total_amount: number;
  payment_method: PaymentMethod | null;
  items: {
    brand_name: string;
    product_name: string;
    volume_ml: number | null;
    is_tester?: boolean;
    option?: string;
    is_decant?: boolean;
    quantity: number;
    price_applied: number;
  }[];
}

/** A store sale's receipt to send the buyer in WhatsApp: «Товарный чек», said to be not fiscal (the
 * fiscal check is the cash register's), so it is never taken for one. */
export function receiptMessage(o: ReceiptForMessage): string {
  const name = o.contact_name?.trim().split(/\s+/)[0];
  const lines = o.items
    .filter((i) => i.quantity > 0)
    .map(
      (i) =>
        `• ${i.brand_name} ${itemLabel(i.product_name, i.volume_ml, i.is_tester, i.option, i.is_decant)}` +
        ` × ${i.quantity} — ${tenge(i.price_applied * i.quantity)}`,
    );
  const paid = o.payment_method ? ` (${PAYMENT_LABELS[o.payment_method]})` : "";
  return [
    `${name ? `Здравствуйте, ${name}!` : "Здравствуйте!"} Спасибо за покупку в Kyko. Товарный чек № ${o.id} (не фискальный):`,
    ...lines,
    `Итого: ${tenge(o.total_amount)}${paid}.`,
    "Будем рады видеть вас снова!",
  ].join("\n");
}
