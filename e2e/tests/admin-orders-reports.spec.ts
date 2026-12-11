import {
  adminToken,
  api,
  ensureStock,
  expect,
  loginAsAdmin,
  newCustomer,
  placeOrder,
  product,
  test,
  volume,
} from "./support";

// The admin's orders list, order editing, overview, till helpers, sales and promotions
// (site side; the app mirrors them).

test.describe("Админка: заказы и отчёты", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test("заказы: фильтры в адресе, «← Все заказы» возвращает к ним, заказы покупателя", async ({ page }) => {
    const admin = await adminToken();
    const coco = await product(admin, "coco");
    await ensureStock(admin, volume(coco, 50), 3);
    const buyer = await newCustomer("orders-filter");
    const order = await placeOrder(buyer.token, [{ variant_id: volume(coco, 50).id, quantity: 1 }]);

    await page.goto("/admin/orders");
    await page.getByRole("button", { name: "Сегодня" }).click();
    await expect(page).toHaveURL(/period=today/);
    await page.getByRole("button", { name: /^Новый/ }).click();
    await expect(page).toHaveURL(/status=new/);
    // The status buttons show how many orders each has with the other filters.
    await expect(page.getByRole("button", { name: /^Новый\s*\d+$/ })).toBeVisible();
    await page.getByLabel("Поиск заказа").fill(String(order.id));
    await page.getByLabel("Поиск заказа").press("Enter");
    await expect(page).toHaveURL(new RegExp(`q=${order.id}`));

    await page.locator(`a[href='/admin/orders/${order.id}']`).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`/admin/orders/${order.id}$`));
    await page.getByRole("link", { name: "← Все заказы" }).click();
    await expect(page).toHaveURL(/period=today/);
    await expect(page).toHaveURL(/status=new/);
    await expect(page.getByLabel("Поиск заказа")).toHaveValue(String(order.id));

    // «Пользователи» → the buyer's orders.
    await page.goto(`/admin/users?q=${encodeURIComponent(buyer.email)}`);
    await page.getByRole("link", { name: `Заказы покупателя ${buyer.email}` }).click();
    await expect(page).toHaveURL(new RegExp(`user_id=${buyer.id}`));
    await expect(page.locator(`a[href='/admin/orders/${order.id}']`).filter({ visible: true }).first()).toBeVisible();
    const list = await api("GET", `/admin/orders?user_id=${buyer.id}`, admin);
    expect(list.items.map((o: { id: number }) => o.id)).toEqual([order.id]);
  });

  test("заказ: добавить объём, увеличить количество и поменять адрес", async ({ page }) => {
    const admin = await adminToken();
    const coco = await product(admin, "coco");
    const v50 = volume(coco, 50);
    const v100 = volume(coco, 100);
    await ensureStock(admin, v50, 5);
    await ensureStock(admin, v100, 5);
    const buyer = await newCustomer("order-edit");
    const order = await placeOrder(buyer.token, [{ variant_id: v50.id, quantity: 1 }]);

    await page.goto(`/admin/orders/${order.id}`);
    await page.getByRole("button", { name: "Изменить состав" }).click();
    const panel = page.locator("div.card", { hasText: "Изменить состав заказа" });
    await panel.locator("li", { hasText: "50 мл" }).getByLabel("Больше").click();
    await panel.getByRole("button", { name: "+ Добавить товар" }).click();
    await panel.getByPlaceholder("Название, бренд, артикул или штрихкод").fill("coco");
    await panel.getByRole("button", { name: /Coco Mademoiselle, 100 мл/ }).first().click();
    await expect(panel.getByText("новая", { exact: true })).toBeVisible();
    // The server's preview prices the new line before saving.
    await expect(panel.getByText(/^по \d/)).toBeVisible();
    await panel.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect(page.getByText("Состав заказа изменён")).toBeVisible();

    const edited = await api("GET", `/admin/orders/${order.id}`, admin);
    const qty = Object.fromEntries(
      edited.items.map((i: { variant_id: number; quantity: number }) => [i.variant_id, i.quantity]),
    );
    expect(qty).toEqual({ [v50.id]: 2, [v100.id]: 1 });
    expect(edited.total_amount).toBeGreaterThan(order.total_amount);

    await page.getByRole("button", { name: "Изменить имя, телефон и адрес" }).click();
    const contacts = page.locator("div.card", { hasText: "Данные покупателя" });
    await contacts.getByLabel("Адрес доставки").fill("ул. Сатпаева, 5");
    await contacts.getByRole("button", { name: "Сохранить" }).click();
    await expect.poll(async () => (await api("GET", `/admin/orders/${order.id}`, admin)).delivery_address).toBe(
      "ул. Сатпаева, 5",
    );
  });

  test("обзор: период и плитки ведут в отфильтрованные списки", async ({ page }) => {
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Нужно сделать" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Итоги за период" })).toBeVisible();
    await page.getByRole("button", { name: "7 дней" }).click();
    await expect(page.getByRole("button", { name: "7 дней" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: /Возвраты/ }).first().click();
    await expect(page).toHaveURL(/has_returns=true/);
    await expect(page).toHaveURL(/period=7/);
    await expect(page.getByLabel("С возвратами")).toBeChecked();

    const week = await api("GET", "/admin/stats?days=7", await adminToken());
    expect(week.period_days).toBe(7);
  });

  test("касса: сдача с наличных и итоги смены", async ({ page }) => {
    const admin = await adminToken();
    const coco = await product(admin, "coco");
    await ensureStock(admin, volume(coco, 50), 3);
    await page.goto("/admin/pos");
    await page.getByPlaceholder("Название, бренд или штрихкод").fill("coco");
    await page.getByRole("button", { name: /Chanel Coco Mademoiselle, 50 мл/ }).click();
    // Change is worked out on the page only: too little shows what's missing.
    await page.getByLabel("Получено наличными").fill("100");
    await expect(page.getByText(/Не хватает/)).toBeVisible();
    await page.getByLabel("Получено наличными").fill("10000000");
    await expect(page.getByText(/^Сдача /)).toBeVisible();

    await page.getByRole("button", { name: "Итоги смены" }).click();
    await expect(page.getByRole("heading", { name: "Итоги смены" })).toBeVisible();
    await expect(page.getByText("Все кассиры")).toBeVisible();
  });

  test("аналитика: продажи и «Завести товар» из ненайденного", async ({ page }) => {
    await page.goto("/admin/analytics");
    const sales = page.getByRole("region", { name: "Продажи" });
    await expect(sales.getByText("Средний чек")).toBeVisible();
    await expect(sales.getByText("Топ-20 по выручке")).toBeVisible();

    await page.goto("/admin/products/new?name=Тестовый%20аромат");
    await expect(page.getByLabel("Название", { exact: true })).toHaveValue("Тестовый аромат");
  });

  test("акции: копия выключена, включение переключателем после вопроса", async ({ page }) => {
    const admin = await adminToken();
    const title = `E2E копия ${Date.now()}`;
    // A discount nothing else in the e2e catalog uses, starting far ahead: even if this test
    // stops halfway, no other spec ever sees a price changed by it. Both are deleted at the end.
    const original = await api("POST", "/admin/promotions", admin, {
      title,
      discount_percent: 10,
      is_active: false,
      all_products: true,
      starts_on: "2099-01-01",
    });
    const ids: number[] = [original.id];
    try {
      await page.goto("/admin/promotions");
      const row = page.locator("div.card", { hasText: title }).first();
      await row.getByRole("button", { name: "Дублировать" }).click();
      await expect(page).not.toHaveURL(new RegExp(`/admin/promotions/${original.id}$`));
      await expect(page).toHaveURL(/\/admin\/promotions\/\d+$/);
      const copyId = Number(page.url().split("/").pop());
      ids.push(copyId);
      const copy = await api("GET", `/admin/promotions/${copyId}`, admin);
      expect(copy).toMatchObject({ title: `${title} (копия)`, is_active: false, all_products: true });

      await page.goto("/admin/promotions");
      const toggle = page.getByLabel(`Включена: ${title} (копия)`);
      // Switching a discount on asks first, naming the percent and the scope; «Отмена» keeps it off.
      let question = "";
      page.once("dialog", (d) => {
        question = d.message();
        void d.dismiss();
      });
      await toggle.click();
      await expect.poll(() => question).toContain("−10%");
      expect(question).toContain("весь каталог");
      await expect(toggle).not.toBeChecked();
      expect((await api("GET", `/admin/promotions/${copyId}`, admin)).is_active).toBe(false);

      page.once("dialog", (d) => void d.accept());
      await toggle.click();
      await expect.poll(async () => (await api("GET", `/admin/promotions/${copyId}`, admin)).is_active).toBe(true);
      // Off is one tap, no question.
      await toggle.click();
      await expect.poll(async () => (await api("GET", `/admin/promotions/${copyId}`, admin)).is_active).toBe(false);
    } finally {
      for (const id of ids) await api("DELETE", `/admin/promotions/${id}`, admin).catch(() => undefined);
    }
  });

  test("заказ: «Другой объём» на объём, который уже есть, переносит штуки в его строку", async ({ page }) => {
    const admin = await adminToken();
    const coco = await product(admin, "coco");
    const v50 = volume(coco, 50);
    const v100 = volume(coco, 100);
    await ensureStock(admin, v50, 5);
    await ensureStock(admin, v100, 5);
    const buyer = await newCustomer("order-swap");
    const order = await placeOrder(buyer.token, [
      { variant_id: v50.id, quantity: 2 },
      { variant_id: v100.id, quantity: 1 },
    ]);

    await page.goto(`/admin/orders/${order.id}`);
    await page.getByRole("button", { name: "Изменить состав" }).click();
    const panel = page.locator("div.card", { hasText: "Изменить состав заказа" });
    await panel.locator("li", { hasText: "50 мл" }).getByRole("button", { name: "Другой объём" }).click();
    await panel.getByRole("button", { name: /Coco Mademoiselle, 100 мл/ }).first().click();
    await expect(panel.getByText(/уже есть в заказе — количество в его строке теперь 3 шт\./)).toBeVisible();
    await panel.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect(page.getByText("Состав заказа изменён")).toBeVisible();

    const edited = await api("GET", `/admin/orders/${order.id}`, admin);
    const qty = Object.fromEntries(
      edited.items.map((i: { variant_id: number; quantity: number }) => [i.variant_id, i.quantity]),
    );
    expect(qty).toEqual({ [v50.id]: 0, [v100.id]: 3 });
    expect(edited.items).toHaveLength(2);
  });
});
