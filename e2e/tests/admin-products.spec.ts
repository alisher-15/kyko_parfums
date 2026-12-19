import { adminToken, api, expect, loginAsAdmin, test, type Json } from "./support";

// The owner's product tools: «Не продаётся на сайте» (tile, filter, reason) with bulk actions,
// decant prices from the bottle and «+ Тестер» on the card, the new-product form's first volume
// with a brand created in place, and «Создать похожий».

async function perfumeSection(admin: string): Promise<number> {
  const sections = await api("GET", "/admin/categories", admin);
  return sections.find((c: { name: string; parent_id: number | null }) => c.name === "Парфюмерия" && c.parent_id === null).id;
}

test("не продаётся на сайте: плитка, фильтр с причиной и «Показать на сайте» для выбранных", async ({ page }) => {
  const admin = await adminToken();
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const brand = await api("POST", "/admin/brands", admin, { name: `E2E NotSold ${tag}` });
  const make = (name: string, isActive: boolean, variants: Json[]) =>
    api("POST", "/admin/products", admin, { brand_id: brand.id, name, is_active: isActive, variants });
  await make(`E2E Sold ${tag}`, true, [{ volume_ml: 50, retail_price: 20000, stock: 1 }]);
  const hidden = await make(`E2E Hidden ${tag}`, false, [{ volume_ml: 50, retail_price: 20000, stock: 1 }]);
  await make(`E2E NoPrice ${tag}`, true, []);

  await loginAsAdmin(page);
  await page.goto("/admin");
  await page.getByRole("link", { name: /Не продаётся на сайте/ }).click();
  await page.waitForURL(/\/admin\/products\?.*not_sold=true/);

  // Only products switched on for the site: the hidden one is in «Скрытые», not here. A new perfume
  // saved without a volume has only its empty decants: «нет цены».
  await page.goto(`/admin/products?brand_id=${brand.id}&not_sold=true`);
  await expect(page.getByRole("heading", { name: "Товары · 1" })).toBeVisible();
  await expect(page.getByText("Не продаётся: нет цены").filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Убрать фильтр «Не продаётся на сайте»" })).toBeVisible();

  // The hidden one is ticked among «Скрытые» and shown: the question names what is done.
  await page.goto(`/admin/products?brand_id=${brand.id}&is_active=false`);
  await expect(page.getByRole("heading", { name: "Товары · 1" })).toBeVisible();
  await page.getByLabel(`Выбрать «E2E Hidden ${tag}»`).filter({ visible: true }).check();
  const bar = page.getByRole("region", { name: "Действия с выбранными" });
  let question = "";
  page.once("dialog", (d) => {
    question = d.message();
    void d.accept();
  });
  await bar.getByRole("button", { name: "Показать на сайте" }).click();
  await expect(page.getByText(/Изменено товаров: 1/)).toBeVisible();
  expect(question).toBe("Показать на сайте 1 товар(ов)?");
  await expect(page.getByRole("heading", { name: "Товары · 0" })).toBeVisible();
  expect((await api("GET", `/admin/products/${hidden.id}`, admin)).is_active).toBe(true);

  // «Сбросить фильтры» takes every filter away.
  await page.getByRole("button", { name: "Сбросить фильтры" }).click();
  await expect(page).not.toHaveURL(/not_sold/);
  await expect(page.getByRole("button", { name: /^Убрать фильтр/ })).toHaveCount(0);
});

test("карточка: цены распивов из флакона и «+ Тестер»", async ({ page }) => {
  const admin = await adminToken();
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const brand = await api("POST", "/admin/brands", admin, { name: `E2E Decants ${tag}` });
  const product = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: `E2E Decant Eau ${tag}`,
    category_id: await perfumeSection(admin),
    is_active: true,
    variants: [{ volume_ml: 100, retail_price: 40000, wholesale_price: 35000, cost_price: 20000, stock: 2 }],
  });
  const variants = async (): Promise<Json[]> => (await api("GET", `/admin/products/${product.id}`, admin)).variants;

  await loginAsAdmin(page);
  await page.goto(`/admin/products/${product.id}`);

  // An unsaved edit of the 5 ml decant's article (rows: the bottle, then 3 / 5 / 10 ml decants).
  await page.getByLabel("Артикул", { exact: true }).nth(2).fill(`E2E-5-${tag}`);

  // 40 000 ₸ for 100 ml × 1.5 = 600 ₸ a ml: 3 / 5 / 10 ml for 1 800 / 3 000 / 6 000 ₸.
  const block = page.getByRole("region", { name: "Цены распивов" });
  await block.getByLabel("Множитель цены распива").fill("1.5");
  await expect(block.getByLabel("Цена за мл")).toHaveValue("600");
  await block.getByRole("button", { name: "Сохранить и показать" }).click();
  const decants = async () =>
    (await variants())
      .filter((v) => v.is_decant)
      .sort((a, b) => a.volume_ml - b.volume_ml)
      .map((v) => [v.volume_ml, v.retail_price, v.is_active, v.sku]);
  await expect
    .poll(decants)
    .toEqual([
      [3, 1800, true, null],
      [5, 3000, true, null],
      [10, 6000, true, null],
    ]);

  // «Сохранить всё» writes only the edited article: the new price and «На сайте» stay.
  await page.getByRole("button", { name: "Сохранить всё (1)" }).click();
  await expect
    .poll(decants)
    .toEqual([
      [3, 1800, true, null],
      [5, 3000, true, `E2E-5-${tag}`],
      [10, 6000, true, null],
    ]);

  // A tester of the bottle: 10% off its prices, no cost (the supplier's price list sets it),
  // hidden from customers until ticked.
  await page.getByRole("button", { name: "+ Тестер" }).click();
  const form = page.getByRole("group", { name: "Новый тестер" });
  await form.getByLabel("Скидка тестера, %").fill("10");
  await form.getByRole("button", { name: "Создать тестер" }).click();
  await expect
    .poll(async () => (await variants()).find((v) => v.is_tester) ?? null)
    .toMatchObject({ volume_ml: 100, retail_price: 36000, wholesale_price: 31500, cost_price: null, is_active: false });
  await expect(page.getByRole("button", { name: "+ Тестер" })).toHaveCount(0);
});

test("новый товар: бренд создаётся из поля, первый объём сразу с ценой; «Создать похожий»", async ({ page }) => {
  const admin = await adminToken();
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const brandName = `E2E Inline ${tag}`;
  const name = `E2E First ${tag}`;

  await loginAsAdmin(page);
  await page.goto("/admin/products/new");
  await page.getByLabel("Название").fill(name);
  await page.getByRole("combobox", { name: "Бренд" }).fill(brandName);
  await page.getByRole("option", { name: `+ Создать бренд «${brandName}»` }).click();
  await expect(page.getByRole("combobox", { name: "Бренд" })).toHaveValue(brandName);

  // A barcode with no price is not dropped silently: the form says what is missing.
  await page.getByLabel("Штрихкод первого объёма").fill("4006000123459");
  await page.getByRole("button", { name: "Создать товар" }).click();
  await expect(page.getByText("Первый объём: укажите розничную цену больше 0 или очистите его поля").first()).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/products\/new$/);
  await page.getByLabel("Штрихкод первого объёма").fill("");

  // Typing the first volume's price never ticks «Показывать на сайте»: publishing is the owner's.
  const shown = await page.getByLabel("Показывать на сайте").isChecked();
  await page.getByLabel("Объём, мл").fill("50");
  await page.getByLabel(/^Розница/).fill("30000");
  expect(await page.getByLabel("Показывать на сайте").isChecked()).toBe(shown);
  await page.getByRole("button", { name: "Создать товар" }).click();
  await page.waitForURL(/\/admin\/products\/\d+$/);
  const id = Number(page.url().split("/").pop());

  const created = await api("GET", `/admin/products/${id}`, admin);
  expect(created.brand.name).toBe(brandName);
  expect(created.is_active).toBe(shown);
  expect(created.variants.find((v: Json) => !v.is_decant)).toMatchObject({ volume_ml: 50, retail_price: 30000 });

  // «Создать похожий»: the same brand and section, a new name and no volumes.
  await page.getByRole("link", { name: "Создать похожий" }).click();
  await page.waitForURL(`/admin/products/new?like=${id}`);
  await expect(page.getByRole("heading", { name: new RegExp(`Похожий на «${brandName}`) })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Бренд" })).toHaveValue(brandName);
  await expect(page.getByLabel("Название")).toHaveValue("");
  // The same brand and name again: the form says the product is there (a new volume goes in its
  // card), before anything is created.
  await page.getByLabel("Название").fill(name);
  await expect(page.getByTestId("new-product-exists")).toContainText(name);

  // A «like» that is not a product number is said, never an endless spinner.
  await page.goto("/admin/products/new?like=abc");
  await expect(page.getByText("Нет товара «abc» для «Создать похожий»: форма пустая")).toBeVisible();
  await expect(page.getByLabel("Название")).toBeVisible();
});

test("цены распивов для многих: ставятся ровно проверенные цены", async ({ page }) => {
  const admin = await adminToken();
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const brand = await api("POST", "/admin/brands", admin, { name: `E2E Bulk Decants ${tag}` });
  const product = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: `E2E Bulk Eau ${tag}`,
    category_id: await perfumeSection(admin),
    is_active: true,
    variants: [{ volume_ml: 100, retail_price: 40000, stock: 1 }],
  });

  await loginAsAdmin(page);
  await page.goto("/admin/products/decants");
  await page.getByLabel("Бренд").selectOption(String(brand.id));
  await page.getByLabel("Множитель", { exact: true }).fill("1.5");
  await page.getByRole("button", { name: "Проверить" }).click();
  await expect(page.getByRole("button", { name: "Поставить цены (1)" })).toBeVisible();
  // Another multiplier typed: the old preview is gone, it would not be what is written.
  await page.getByLabel("Множитель", { exact: true }).fill("2");
  await expect(page.getByRole("button", { name: /Поставить цены/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Проверить" }).click();
  // 400 ₸ a ml × 2 = 800 ₸: 2 400 / 4 000 / 8 000 ₸.
  let question = "";
  page.once("dialog", (d) => {
    question = d.message();
    void d.accept();
  });
  await page.getByRole("button", { name: "Поставить цены (1)" }).click();
  await expect(page.getByText(/Готово: товаров 1/)).toBeVisible();
  expect(question).toContain("множитель 2");
  const variants: Json[] = (await api("GET", `/admin/products/${product.id}`, admin)).variants;
  expect(
    variants
      .filter((v) => v.is_decant)
      .sort((a, b) => a.volume_ml - b.volume_ml)
      .map((v) => v.retail_price),
  ).toEqual([2400, 4000, 8000]);
});
