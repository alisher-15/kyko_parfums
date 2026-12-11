import { randomEan } from "./barcodes";
import { API, adminToken, api, createProduct, expect, loginAsAdmin, test } from "./support";

/** Эрик's layout (a supplier added by the owner can read it too): barcode, line, «ОПТ». */
function barcodeCsv(barcode: string, line: string, price: number): Buffer {
  const rows = [
    ["опт", "", "Товар обмену не подлежит", "ПРИМ", "ОПТ", 480],
    ["", "ШТРИХ - КОД"],
    [price, barcode, line, "", price, price - 100],
  ];
  return Buffer.from(rows.map((r) => [...r, "", "", "", "", "", ""].slice(0, 6).join(";")).join("\n"), "utf-8");
}

const tag = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

test("поставщики: добавить, переименовать, «не наш товар» с «Вернуть», удалить", async ({ page }) => {
  const admin = await adminToken();
  const name = `E2E Поставщик ${tag()}`;
  const renamed = `${name} опт`;
  const line = `E2E чужая строка ${tag()}`;

  await loginAsAdmin(page);
  await page.goto("/admin/suppliers");
  await page.getByRole("button", { name: "+ Добавить поставщика" }).click();
  await page.getByLabel("Имя поставщика").fill(name);
  await page.getByLabel("Формат прайса").selectOption("barcode_kzt");
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  const heading = (text: string) => page.getByRole("heading", { name: text, exact: true });
  await expect(heading(name)).toBeVisible();
  const card = page.locator(".card", { has: heading(name) });
  await expect(card.getByText("основной")).toHaveCount(0);

  await card.getByRole("button", { name: "Изменить" }).click();
  await card.getByLabel("Имя поставщика").fill(renamed);
  await card.getByRole("button", { name: "Сохранить" }).click();
  await expect(heading(renamed)).toBeVisible();
  const suppliers = await api("GET", "/admin/suppliers", admin);
  const id = suppliers.find((s: { name: string }) => s.name === renamed).id;

  // A line marked «не наш товар» shows in its list, and «Вернуть» takes the mark off.
  await api("POST", `/admin/suppliers/${id}/links`, admin, { line, variant_id: null });
  await page.reload();
  const card2 = page.locator(".card", { has: heading(renamed) });
  await card2.getByRole("button", { name: "не наш товар: 1" }).click();
  const ignored = card2.getByTestId("ignored-lines");
  await expect(ignored).toContainText(line);
  await ignored.getByRole("button", { name: "Вернуть" }).click();
  await expect(ignored).not.toContainText(line);
  await expect.poll(async () => (await api("GET", `/admin/suppliers/${id}/ignored`, admin)).length).toBe(0);

  // Nothing of it is left: it can be deleted (the main supplier can't).
  await card2.getByRole("button", { name: "Изменить" }).click();
  page.once("dialog", (d) => d.accept());
  await card2.getByRole("button", { name: "Удалить поставщика" }).click();
  await expect(heading(renamed)).toHaveCount(0);
  const kanat = page.locator(".card", { has: page.getByRole("heading", { name: /Канат/ }) });
  await kanat.getByRole("button", { name: "Изменить" }).click();
  await expect(kanat.getByRole("button", { name: "Удалить поставщика" })).toHaveCount(0);
});

test("заказ поставщику: что заказать, количество, черновик приёмки", async ({ page }) => {
  const admin = await adminToken();
  const supplierName = `E2E Заказ ${tag()}`;
  const supplier = await api("POST", "/admin/suppliers", admin, { name: supplierName, price_format: "barcode_kzt" });
  // Two left of the volume: «Пополнять до» 5 suggests 3. Only this supplier has its price.
  const { product, volume } = await createProduct(admin, [{ volume_ml: 50, stock: 2, retail_price: 20000 }]);
  const ean = randomEan();
  await api("POST", `/admin/variants/${volume(50).id}/barcodes`, admin, { code: ean });
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(barcodeCsv(ean, `E2E ${product.name} 50ML`, 7000))]), "list.csv");
  const res = await fetch(`${API}/admin/suppliers/${supplier.id}/price-list?dry_run=false`, {
    method: "POST",
    headers: { Authorization: `Bearer ${admin}` },
    body: form,
  });
  expect(res.ok).toBe(true);

  await loginAsAdmin(page);
  await page.goto("/admin/receipts");
  await page.getByRole("link", { name: "Заказ поставщику" }).click();
  await page.waitForURL(/\/admin\/receipts\/order/);
  await page.getByLabel("Поставщик", { exact: true }).selectOption({ label: supplierName });
  const qty = page.getByLabel(new RegExp(`^Количество .*${product.name}, 50 мл$`));
  await expect(qty).toHaveValue("3");
  await expect(page.locator("tr", { hasText: product.name })).toContainText(/7\s000/);
  await qty.fill("4");
  await expect(page.getByText(/Выбрано:\s*1 поз\./)).toBeVisible();

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Создать приёмку" }).click();
  await page.waitForURL(/\/admin\/receipts\/\d+$/);
  const receipt = await api("GET", `/admin/receipts/${page.url().split("/").pop()}`, admin);
  expect(receipt).toMatchObject({ status: "draft", supplier: supplierName });
  expect(receipt.items).toHaveLength(1);
  expect(receipt.items[0]).toMatchObject({ variant_id: volume(50).id, quantity: 4, cost_price: 7000 });
  await expect(page.getByLabel("Поставщик", { exact: true })).toHaveValue(supplierName);

  // The draft receipt brings what was missing: opening the order again suggests nothing twice.
  await page.goto("/admin/receipts/order");
  await page.getByLabel("Поставщик", { exact: true }).selectOption({ label: supplierName });
  await expect(page.getByText("Сейчас у этого поставщика заказывать нечего.")).toBeVisible();
});

test("проверка прайса: отмена «Применить» оставляет разобранное, старая проверка сбрасывается после нового прайса", async ({
  page,
}) => {
  const admin = await adminToken();
  const supplierName = `E2E Прайс ${tag()}`;
  const supplier = await api("POST", "/admin/suppliers", admin, { name: supplierName, price_format: "barcode_kzt" });
  const line = `E2E чужая строка ${tag()}`;

  await loginAsAdmin(page);
  await page.goto("/admin/suppliers");
  const card = page.locator(".card", { has: page.getByRole("heading", { name: supplierName, exact: true }) });
  await card.locator(`input[type=file][aria-label="Прайс ${supplierName}"]`).setInputFiles({
    name: "monday.csv",
    mimeType: "text/csv",
    buffer: barcodeCsv(randomEan(), line, 7000),
  });
  await expect(card.getByText("Проверка «monday.csv» — ещё ничего не изменено")).toBeVisible();
  await card.locator("li", { hasText: line }).getByRole("button", { name: "Не наш товар" }).click();
  await expect(card.getByTestId("handled-lines")).toContainText(line);

  // «Отмена» in the question changes nothing: the handled line and its «Вернуть» stay.
  page.once("dialog", (d) => d.dismiss());
  await card.getByRole("button", { name: "Применить" }).click();
  await expect(card.getByTestId("handled-lines")).toContainText(line);

  // The review comes back with the page while no newer list was uploaded…
  await page.reload();
  await expect(card.getByText("Проверка «monday.csv» — ещё ничего не изменено")).toBeVisible();

  // …but not once another list was applied elsewhere: that file would bring old costs back.
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(barcodeCsv(randomEan(), `E2E ${tag()}`, 5000))]), "wednesday.csv");
  const res = await fetch(`${API}/admin/suppliers/${supplier.id}/price-list?dry_run=false`, {
    method: "POST",
    headers: { Authorization: `Bearer ${admin}` },
    body: form,
  });
  expect(res.ok).toBe(true);
  await page.reload();
  await expect(card.getByText(/Проверка прайса «monday\.csv» сброшена/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Применить" })).toHaveCount(0);
});

test("приёмки: «Показать ещё», другой фильтр и обратно — снова первая страница", async ({ page }) => {
  const admin = await adminToken();
  const supplier = `E2E Пачка ${tag()}`;
  const made: number[] = [];
  for (let i = 0; i < 31; i++) made.push((await api("POST", "/admin/receipts", admin, { supplier })).id);
  // The newest receipt is someone else's: until the search applies, the list shows it.
  await api("POST", "/admin/receipts", admin, { supplier: `E2E Другой ${tag()}` });
  const link = (id: number) => page.getByRole("link", { name: new RegExp(`Приёмка № ${id}\\b`) });

  await loginAsAdmin(page);
  await page.goto("/admin/receipts");
  await page.getByPlaceholder("Поставщик или № накладной").fill(supplier);
  // The search waits for a pause in typing: until it applies, the unfiltered list (and its
  // «Показать ещё») is on the page, with the other supplier's receipt on top.
  await expect(link(made[30])).toBeVisible();
  await expect(page.locator("main li").filter({ hasNotText: supplier })).toHaveCount(0);
  await expect(page.locator("main li")).toHaveCount(30);
  await page.getByRole("button", { name: "Показать ещё" }).click();
  await expect(page.locator("main li")).toHaveCount(31);
  await expect(link(made[0])).toBeVisible();

  await page.getByRole("button", { name: "Проведённые" }).click();
  await expect(page.getByText("Таких приёмок нет.")).toBeVisible();
  await page.getByRole("button", { name: "Все", exact: true }).click();
  // The first page again: the newest are there, the oldest waits for «Показать ещё».
  await expect(link(made[30])).toBeVisible();
  await expect(page.locator("main li")).toHaveCount(30);
  await expect(link(made[0])).toHaveCount(0);
});

test("приёмки и инвентаризации: поиск и «Черновики / Проведённые»", async ({ page }) => {
  const admin = await adminToken();
  const t = tag();
  const receipt = await api("POST", "/admin/receipts", admin, { supplier: `E2E Поиск ${t}`, number: `N-${t}` });
  const count = await api("POST", "/admin/counts", admin, { note: `E2E полка ${t}` });

  await loginAsAdmin(page);
  await page.goto("/admin/receipts");
  await page.getByPlaceholder("Поставщик или № накладной").fill(`N-${t}`);
  await expect(page.getByRole("link", { name: new RegExp(`Приёмка № ${receipt.id}\\b`) })).toBeVisible();
  await expect(page.locator("main li")).toHaveCount(1);
  await page.getByRole("button", { name: "Проведённые" }).click();
  await expect(page.getByText("Таких приёмок нет.")).toBeVisible();
  await page.getByRole("button", { name: "Черновики" }).click();
  await expect(page.locator("main li")).toHaveCount(1);

  await page.goto("/admin/inventory");
  await page.getByPlaceholder("Комментарий или номер").fill(`полка ${t}`);
  await expect(page.getByRole("link", { name: new RegExp(`Пересчёт № ${count.id}\\b`) })).toBeVisible();
  await expect(page.locator("main li")).toHaveCount(1);
});

test("инвентаризация: только расхождения и «Что не отсканировано» с нулём", async ({ page }) => {
  const admin = await adminToken();
  const { product, volume } = await createProduct(admin, [
    { volume_ml: 50, stock: 2, retail_price: 20000 },
    { volume_ml: 100, stock: 3, retail_price: 30000 },
  ]);
  const brand = product.name.replace("E2E Product", "E2E Brand");
  const count = await api("POST", "/admin/counts", admin, {});
  await api("POST", `/admin/counts/${count.id}/lines`, admin, { variant_id: volume(50).id, quantity: 2 });

  await loginAsAdmin(page);
  await page.goto(`/admin/inventory/${count.id}`);
  await page.getByLabel("Только расхождения").check();
  await expect(page.getByText("Расхождений нет: всё сошлось.")).toBeVisible();
  await page.getByLabel("Только расхождения").uncheck();

  await page.getByRole("button", { name: "Что не отсканировано" }).click();
  const panel = page.getByTestId("missing-panel");
  const scope = panel.getByLabel("Бренд или раздел");
  const option = await scope.locator("option", { hasText: brand }).getAttribute("value");
  await scope.selectOption(option!);
  await expect(panel).toContainText(`${product.name}, 100 мл`);
  await expect(panel).toContainText("в системе 3 шт.");
  await expect(panel).not.toContainText(`${product.name}, 50 мл`);
  page.once("dialog", (d) => d.accept());
  await panel.getByRole("button", { name: /Добавить их с 0 · 1 поз\./ }).click();
  await expect(page.getByText(/Добавлено с нулём: 1 поз\./)).toBeVisible();
  await expect(panel.getByText("Здесь всё отсканировано.")).toBeVisible();

  const after = await api("GET", `/admin/counts/${count.id}`, admin);
  expect(after.items.find((i: { variant_id: number }) => i.variant_id === volume(100).id)).toMatchObject({ counted: 0, expected: 3 });
  await page.getByLabel("Только расхождения").check();
  await expect(page.locator("li", { hasText: `${product.name}, 100 мл` })).toBeVisible();
  await expect(page.locator("li", { hasText: `${product.name}, 50 мл` })).toHaveCount(0);
});
