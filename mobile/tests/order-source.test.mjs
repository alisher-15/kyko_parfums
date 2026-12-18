// The order lists' tag (src/lib/format.ts orderSourceLabel), as the site's ChannelTag says it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { orderSourceLabel } from "../src/lib/format.ts";

test("a manager's order says where it was taken, a customer's own says «Сайт»", () => {
  const online = { channel: "online", payment_method: null, paid_at: null };
  assert.equal(orderSourceLabel(online), "Сайт");
  assert.equal(orderSourceLabel({ ...online, taken_via: "whatsapp" }), "WhatsApp");
  assert.equal(orderSourceLabel({ ...online, taken_via: "instagram" }), "Instagram");
  assert.equal(orderSourceLabel({ ...online, taken_via: "phone" }), "Телефон");
});

test("the payment shows once it is marked; a till sale always shows its own", () => {
  const paid = { channel: "online", taken_via: "whatsapp", payment_method: "transfer" };
  assert.equal(orderSourceLabel({ ...paid, paid_at: null }), "WhatsApp");
  assert.equal(
    orderSourceLabel({ ...paid, paid_at: "2026-12-13T10:00:00Z" }),
    "WhatsApp · Kaspi / перевод",
  );
  assert.equal(
    orderSourceLabel({ channel: "store", payment_method: "cash" }),
    "Магазин · Наличные",
  );
});
