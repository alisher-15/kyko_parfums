import fs from "node:fs";
import {
  adminToken,
  api,
  call,
  DEMO_PASSWORD,
  ensureStock,
  expect,
  loginAsAdmin,
  newCustomer,
  placeOrder,
  product,
  test,
  tokenFor,
} from "./support";
import { randomEan } from "./barcodes";

test.describe("Админка", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test("дашборд", async ({ page }) => {
    await expect(page).toHaveURL(/\/admin$/);
    // The page's own title: on a computer the phone's «Меню · Обзор» button is hidden.
    await expect(page.getByRole("heading", { level: 1, name: "Обзор" })).toBeVisible();
    const stats = await api("GET", "/admin/stats", await adminToken());
    expect(stats.products_total).toBeGreaterThan(0);
    for (const key of ["revenue_total", "pending_total", "gross_profit", "stock_value", "orders_by_status"]) {
      expect(stats).toHaveProperty(key);
    }
    await expect(page.getByText("Выручка · выданные заказы")).toBeVisible();
    await expect(page.getByText(/В работе, ещё не выдано/)).toBeVisible();
  });

  test("бренд, товар и объём с ценами и себестоимостью", async ({ page }) => {
    const admin = await adminToken();
    const brand = `E2E Brand ${Date.now()}`;
    const name = `E2E Eau ${Date.now()}`;

    await page.goto("/admin/brands");
    await page.getByPlaceholder("Новый бренд").fill(brand);
    await page.getByRole("button", { name: "Добавить" }).click();
    await expect(page.locator(`input[value="${brand}"]`)).toBeVisible();

    await page.goto("/admin/products/new");
    await page.getByLabel("Название").fill(name);
    await page.getByRole("combobox", { name: "Бренд" }).fill(brand);
    await page.getByRole("option", { name: brand, exact: true }).click();
    // A new product starts hidden: it has no priced volume yet.
    const shown = page.locator("form").getByLabel("Показывать на сайте");
    await expect(shown).not.toBeChecked();
    await expect(page.getByText(/Новый товар пока скрыт с сайта/)).toBeVisible();
    await page.getByRole("button", { name: "Создать товар" }).click();
    await page.waitForURL(/\/admin\/products\/\d+$/);
    const productId = Number(page.url().split("/").pop());
    // The edit page says it is hidden until it is shown.
    const hiddenPanel = page.getByTestId("product-hidden");
    await expect(hiddenPanel).toContainText("Товар скрыт с сайта");

    // On narrow screens every field of the new volume has its own label.
    await page.setViewportSize({ width: 1200, height: 860 });
    const field = (label: string | RegExp) => page.getByLabel(label).filter({ visible: true }).last();
    await field("Объём, мл").fill("50");
    await field("Остаток, шт.").fill("7");
    await field(/^Розница/).fill("25000");
    await field(/^Опт/).fill("19000");
    await field(/^Себестоимость/).fill("12000");
    await page.getByRole("button", { name: "Добавить", exact: true }).click();

    // (a new perfume also carries its hidden 3 / 5 / 10 ml decants)
    const bottles = async () =>
      (await api("GET", `/admin/products/${productId}`, admin)).variants.filter((x: { is_decant: boolean }) => !x.is_decant);
    await expect.poll(async () => (await bottles()).length).toBe(1);
    const [v] = await bottles();
    expect(v).toMatchObject({ volume_ml: 50, stock: 7, retail_price: 25000, wholesale_price: 19000, cost_price: 12000 });
    // The volume remembers its markups on the cost, and the card shows them.
    expect(v).toMatchObject({ retail_markup: 108.3333, wholesale_markup: 58.3333, bulk_markup: null });
    await expect(page.getByText("Наценка: розница 108,3% · опт 58,3%")).toBeVisible();
    const moves = await api("GET", `/admin/products/${productId}/stock-movements`, admin);
    expect(moves).toHaveLength(1);
    expect(moves[0].delta).toBe(7);
    expect((await api("GET", `/admin/products/${productId}`, admin)).is_active).toBe(false);
    // Priced now: the owner shows it from the panel; the form takes it over, so saving the form
    // doesn't hide it again.
    await hiddenPanel.getByRole("button", { name: "Показать на сайте" }).click();
    await expect(hiddenPanel).toHaveCount(0);
    await expect(shown).toBeChecked();
    await page.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect(page.getByText("Сохранено", { exact: true })).toBeVisible();
    expect((await api("GET", `/admin/products/${productId}`, admin)).is_active).toBe(true);
    expect((await api("GET", `/products?q=${encodeURIComponent(name)}`)).total).toBe(1);

    // No photo was added: the filter «Без фото» finds it, and loses it once a photo is set.
    await page.goto("/admin/products");
    // The rarer filters are folded under «Ещё фильтры».
    await expect(page.getByLabel("Без фото")).toBeHidden();
    await page.getByRole("button", { name: /^Ещё фильтры/ }).click();
    await page.getByLabel("Без фото").check();
    await expect(page.getByRole("button", { name: "Ещё фильтры · 1" })).toBeVisible();
    await page.getByPlaceholder("Название, бренд, артикул, штрихкод").fill(name);
    await page.getByRole("button", { name: "Найти" }).click();
    await expect(page.getByRole("heading", { name: "Товары · 1" })).toBeVisible();
    await expect(page.getByRole("link", { name }).first()).toBeVisible();

    // Opening a product and going back keeps the search and the filters: by the product's link
    // back to the list and by the browser's back button.
    const listIsAsLeft = async () => {
      await expect(page).toHaveURL(/\/admin\/products\?.*no_photo=true/);
      // The applied filter shows as a chip.
      await expect(page.getByRole("button", { name: "Убрать фильтр «Без фото»" })).toBeVisible();
      await expect(page.getByPlaceholder("Название, бренд, артикул, штрихкод")).toHaveValue(name);
      await expect(page.getByRole("heading", { name: "Товары · 1" })).toBeVisible();
    };
    await page.getByRole("link", { name }).first().click();
    await page.waitForURL(`/admin/products/${productId}`);
    await page.getByRole("link", { name: "← К списку товаров" }).click();
    await listIsAsLeft();
    await page.getByRole("link", { name }).first().click();
    await page.waitForURL(`/admin/products/${productId}`);
    await page.goBack();
    await listIsAsLeft();

    await api("PATCH", `/admin/products/${productId}`, admin, { image_url: "/bottles/adidas-ice-dive.jpg" });
    await page.getByRole("button", { name: "Убрать фильтр «Без фото»" }).click();
    await page.getByRole("button", { name: /^Ещё фильтры/ }).click();
    await page.getByLabel("Без фото").check();
    await expect(page.getByRole("heading", { name: "Товары · 0" })).toBeVisible();
  });

  test("товары: «Без штрихкода», экспорт по фильтру и переход к импорту", async ({ page }) => {
    const admin = await adminToken();
    const tag = Date.now();
    const brand = await api("POST", "/admin/brands", admin, { name: `E2E Export ${tag}` });
    const name = `E2E Codes ${tag}`;
    const created = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name,
      variants: [
        { volume_ml: 50, retail_price: 10000, stock: 0 },
        { volume_ml: 100, retail_price: 15000, stock: 0 },
      ],
    });
    const v50 = created.variants.find((v: { volume_ml: number }) => v.volume_ml === 50);
    await api("POST", `/admin/variants/${v50.id}/barcodes`, admin, { code: randomEan() });

    await page.goto("/admin/products");
    await page.getByPlaceholder("Название, бренд, артикул, штрихкод").fill(name);
    await page.getByRole("button", { name: "Найти" }).click();
    await page.getByRole("button", { name: /^Ещё фильтры/ }).click();
    await page.getByLabel("Без штрихкода").check();
    await expect(page).toHaveURL(/no_barcode=true/);
    await expect(page.getByRole("heading", { name: "Товары · 1" })).toBeVisible();

    // The export is the list's: this product, and only its volume without a barcode.
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Экспорт в Excel" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^catalog_\d{4}-\d{2}-\d{2}_filtered\.xlsx$/);
    // The list's own «Импорт» beside the export, not the menu's.
    await page
      .getByRole("heading", { name: "Товары · 1" })
      .locator("..")
      .getByRole("link", { name: "Импорт", exact: true })
      .click();
    await page.waitForURL("/admin/import");
    await page.setInputFiles("input[type=file]", {
      name: "catalog.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: fs.readFileSync(await download.path()),
    });
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    const stat = (label: string) => page.locator(".card", { hasText: label }).locator(".text-2xl");
    // the 100 ml bottle and the 3 hidden decants a new perfume carries: none has a barcode
    await expect(stat("Строк в файле")).toHaveText("4");
    await expect(stat("Новых товаров")).toHaveText("0");
  });

  test("импорт каталога: шаблон, выгрузка каталога и проверка без сохранения", async ({ page }, testInfo) => {
    await page.goto("/admin/import");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Скачать шаблон" }).click(),
    ]);
    const file = testInfo.outputPath("template.xlsx");
    await download.saveAs(file);
    expect(fs.statSync(file).size).toBeGreaterThan(3000);

    await page.setInputFiles("input[type=file]", {
      name: "template.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: fs.readFileSync(file),
    });
    await expect(page.getByRole("button", { name: "template.xlsx" })).toBeVisible();
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    await expect(page.getByText("Проверка завершена")).toBeVisible();
    // The template has a row of a tester (next to the bottle of the same volume).
    await expect(page.locator(".card", { hasText: "Тестеров в файле" })).toContainText("1");

    // The catalog downloads in the same format and imports back without new products.
    const [catalog] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Скачать каталог" }).click(),
    ]);
    expect(catalog.suggestedFilename()).toMatch(/^catalog_\d{4}-\d{2}-\d{2}\.xlsx$/);
    await page.setInputFiles("input[type=file]", {
      name: "catalog.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: fs.readFileSync(await catalog.path()),
    });
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    await expect(page.getByText("Проверка завершена")).toBeVisible();
    const stat = (label: string) => page.locator(".card", { hasText: label }).locator(".text-2xl");
    await expect(stat("Строк в файле")).not.toHaveText("0");
    await expect(stat("Новых товаров")).toHaveText("0");
    await expect(stat("Новых объёмов")).toHaveText("0");
    await expect(stat("Новых штрихкодов")).toHaveText("0");
    await expect(stat("Пропущено строк")).toHaveText("0");
  });

  test("заказ: поиск по номеру и смена статуса", async ({ page }) => {
    const admin = await adminToken();
    const coco = await product(admin, "coco");
    await ensureStock(admin, coco.variants[0], 3);
    const retail = await tokenFor("retail@example.com", DEMO_PASSWORD);
    const order = await placeOrder(retail, [{ variant_id: coco.variants[0].id, quantity: 1 }]);

    await page.goto("/admin/orders");
    await page.getByPlaceholder("№, email, имя, телефон").fill(String(order.id));
    await page.getByPlaceholder("№, email, имя, телефон").press("Enter");
    await page.locator(`a[href='/admin/orders/${order.id}']`).filter({ visible: true }).first().click();
    // The list has a «В обработке» filter too: click the status only once the order page is open.
    await expect(page).toHaveURL(new RegExp(`/admin/orders/${order.id}$`));
    await page.getByRole("button", { name: "В обработке" }).click();
    await expect(page.getByText("Статус изменён")).toBeVisible();

    const saved = await api("GET", `/admin/orders/${order.id}`, admin);
    expect(saved.status).toBe("processing");
    expect(saved.events.length).toBeGreaterThanOrEqual(2);
  });

  test("пользователи: роль и блокировка", async ({ page }) => {
    const admin = await adminToken();
    const customer = await newCustomer("role");
    await page.goto("/admin/users");
    await page.getByPlaceholder("Email, имя, телефон, компания").fill(customer.email);
    await page.getByRole("button", { name: "Найти" }).click();
    const row = page.locator("tr", { hasText: customer.email });
    // Retail to wholesale changes the customer's prices: the page asks first.
    page.once("dialog", (d) => void d.accept());
    await row.locator("select").selectOption("wholesale");
    await expect.poll(async () => (await api("GET", `/admin/users/${customer.id}`, admin)).role).toBe("wholesale");

    // A customer's row offers the customer roles and cashier or warehouse (to take them on as
    // staff, after a confirm), never the owner's role.
    await expect(row.locator("select option")).toHaveText(["Розница", "Опт", "Крупный опт", "Кассир", "Склад"]);

    // Blocking asks first; «Отмена» leaves the account as it is.
    page.once("dialog", (d) => void d.dismiss());
    await row.getByRole("button", { name: "Активен" }).click();
    await expect(row.getByRole("button", { name: "Активен" })).toBeVisible();
    page.once("dialog", (d) => void d.accept());
    await row.getByRole("button", { name: "Активен" }).click();
    await expect(row.getByRole("button", { name: "Заблокирован" })).toBeVisible();
    const res = await call("POST", "/auth/login", null, { email: customer.email, password: customer.password });
    expect(res.status).toBe(403);
  });

  test("настройки цен сохраняются", async ({ page }) => {
    const admin = await adminToken();
    await page.goto("/admin/settings");
    await expect(page.getByRole("heading", { level: 1, name: "Настройки" })).toBeVisible();
    // The everyday switches come first; the price thresholds are folded under «Дополнительно».
    await expect(page.getByText("По сумме заказа")).toBeHidden();
    await page.getByText("Дополнительно: пороги оптовых цен").click();
    await expect(page.getByText("По сумме заказа")).toBeVisible();
    // Saving the settings keeps a dollar rate typed but not saved yet.
    const rate = page.getByRole("form", { name: "Курс доллара" }).getByPlaceholder("например, 505");
    await rate.fill("777");
    await page.getByRole("button", { name: "Сохранить", exact: true }).first().click();
    await expect(page.getByText("Настройки сохранены — новые правила уже действуют на сайте.")).toHaveCount(1);
    await expect(rate).toHaveValue("777");
    const { updated_at: _, ...settings } = await api("GET", "/admin/settings/pricing", admin);
    try {
      await api("PUT", "/admin/settings/pricing", admin, { ...settings, max_store_discount_percent: 15 });
      expect((await api("GET", "/admin/settings/pricing", admin)).max_store_discount_percent).toBe(15);
    } finally {
      await api("PUT", "/admin/settings/pricing", admin, settings);
    }
  });

  test("Telegram: без бота настройки объясняют, как его подключить", async ({ page }) => {
    await page.goto("/admin");
    await page.getByRole("link", { name: "Настройки", exact: true }).click();
    const card = page.getByRole("region", { name: "Уведомления в Telegram" });
    await expect(card.getByText("Бот ещё не подключён")).toBeVisible();
    await expect(card.getByText("TELEGRAM_BOT_TOKEN")).toBeVisible();
    await expect(card.getByRole("button", { name: "Добавить получателя" })).toHaveCount(0);
    const state = await api("GET", "/admin/telegram", await adminToken());
    expect(state).toEqual({ enabled: false, bot_username: null, error: null, recipients: [] });
  });

  test("разделы склада и кассы открываются", async ({ page }) => {
    const menu = page.getByRole("complementary", { name: "Меню админки" }).getByRole("navigation");
    for (const [path, item, heading] of [
      ["/admin/receipts", "Приёмка", "Приёмка товара"],
      ["/admin/inventory", "Пересчёт", "Пересчёт"],
      ["/admin/pos", "Касса", "Касса"],
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
      await expect(menu.getByRole("link", { name: item, exact: true })).toHaveAttribute("aria-current", "page");
    }
  });
});
