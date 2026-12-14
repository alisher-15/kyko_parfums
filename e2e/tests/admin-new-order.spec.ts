import { api, adminToken, ensureStock, expect, login, newCustomer, product, test, volume } from "./support";

test("кассир оформляет заказ из Instagram и отмечает оплату; склад этого не может", async ({ page, openPage }) => {
  const admin = await adminToken();
  const v50 = volume(await product(admin, "coco"), 50);
  const stockBefore = await ensureStock(admin, v50, 3);
  const cashier = await newCustomer("cashier-order", "cashier");
  const phone = `+7 707 ${String(Date.now()).slice(-7, -4)} ${String(Date.now()).slice(-4, -2)} ${String(Date.now()).slice(-2)}`;
  let orderId = 0;

  await login(page, cashier.email, cashier.password);
  await page.waitForURL("**/admin/pos");

  await test.step("«Новый заказ»: гость, Instagram, одна позиция", async () => {
    await page.goto("/admin/orders");
    await page.getByRole("link", { name: "Новый заказ" }).click();
    await page.waitForURL("**/admin/orders/new");
    await page.getByRole("button", { name: "Instagram", exact: true }).click();
    await page.getByLabel("Имя", { exact: true }).fill("Гость Инстаграма");
    await page.getByLabel("Телефон", { exact: true }).fill(phone);
    await page.getByPlaceholder("Название, бренд, артикул или штрихкод").fill("coco");
    await page.getByRole("button", { name: /Chanel Coco Mademoiselle, 50 мл/ }).first().click();
    await expect(page.getByText(/за шт\./)).toBeVisible();
    await page.getByRole("button", { name: "Оформить заказ" }).click();
    await page.waitForURL(/\/admin\/orders\/\d+$/);
    orderId = Number(page.url().split("/").pop());
    await expect(page.getByText(/Принят: Instagram/)).toBeVisible();
  });

  await test.step("заказ на сервере: канал сайта, «Новый», товар списан", async () => {
    const order = await api("GET", `/admin/orders/${orderId}`, admin);
    expect(order.channel).toBe("online");
    expect(order.status).toBe("new");
    expect(order.taken_via).toBe("instagram");
    expect(order.contact_name).toBe("Гость Инстаграма");
    expect(order.paid_at).toBeNull();
    expect(volume(await product(admin, "coco"), 50).stock).toBe(stockBefore - 1);
  });

  await test.step("отметка оплаты попадает в итоги смены кассира", async () => {
    await page.getByRole("button", { name: "Отметить оплату" }).click();
    await page.getByRole("button", { name: "Kaspi / перевод" }).click();
    await page.getByLabel("№ фискального чека (необязательно)").fill("E2E-77");
    await page.getByRole("button", { name: "Оплата получена" }).click();
    await expect(page.getByText(/Оплачено/).first()).toBeVisible();
    // Only the owner takes a payment mark back.
    await expect(page.getByRole("button", { name: "Снять отметку" })).toHaveCount(0);
    // A paid order's lines stay as paid until the owner takes the mark back.
    await expect(page.getByRole("button", { name: "Изменить состав" })).toHaveCount(0);
    await expect(page.getByText(/Заказ оплачен — состав не меняется/)).toBeVisible();

    const order = await api("GET", `/admin/orders/${orderId}`, admin);
    expect(order.payment_method).toBe("transfer");
    expect(order.paid_amount).toBe(order.total_amount);
    expect(order.fiscal_receipt).toBe("E2E-77");
    const summary = await api("GET", "/admin/store/summary", cashier.token);
    expect(summary.mine.online_payments).toBe(1);
    expect(summary.mine.online_payments_total).toBe(order.total_amount);
  });

  await test.step("склад: ни нового заказа, ни оплаты", async () => {
    const worker = await newCustomer("warehouse-order", "warehouse");
    const other = await openPage();
    await login(other, worker.email, worker.password);
    await other.waitForURL("**/admin/orders");
    await expect(other.getByRole("link", { name: "Новый заказ" })).toHaveCount(0);
    await other.goto("/admin/orders/new");
    await expect(other.getByText("Нет доступа к этому разделу.")).toBeVisible();
    await other.goto(`/admin/orders/${orderId}`);
    await expect(other.getByText(/Оплачено/).first()).toBeVisible();
    await expect(other.getByRole("button", { name: "Снять отметку" })).toHaveCount(0);
  });

  await test.step("владелец снимает отметку, и заказ можно отменить", async () => {
    await api("DELETE", `/admin/orders/${orderId}/payment`, admin);
    const cancelled = await api("PATCH", `/admin/orders/${orderId}`, admin, { status: "cancelled" });
    expect(cancelled.status).toBe("cancelled");
    expect(volume(await product(admin, "coco"), 50).stock).toBe(stockBefore);
  });
});
