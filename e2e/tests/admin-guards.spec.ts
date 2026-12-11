import { adminToken, api, createProduct, expect, type Json, loginAsAdmin, test, volume } from "./support";

// What the admin panel guards against: deleting history, importing an unchecked file or its
// stock by surprise, losing a receipt at the till.
test.describe("Админка: защита от ошибок", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test("товар и объём с историей не удаляются: причина видна на странице", async ({ page }) => {
    const admin = await adminToken();
    const { product, volume: vol } = await createProduct(admin, [
      { volume_ml: 50, stock: 2, retail_price: 20000 },
      { volume_ml: 100, stock: 0, retail_price: 30000 },
    ]);
    await page.goto(`/admin/products/${product.id}`);

    // The product: the honest question, then the server's refusal under the header.
    page.once("dialog", (d) => {
      expect(d.message()).toContain("Удалить можно только товар без остатков");
      void d.accept();
    });
    await page.getByRole("button", { name: "Удалить товар" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Товар нельзя удалить" })).toContainText(
      "Отключите «Показывать на сайте»",
    );
    await expect(page).toHaveURL(new RegExp(`/admin/products/${product.id}$`));

    // The 50 ml has stock: refused, and the reason is shown by its row.
    const row50 = page
      .locator("div.rounded-xl", { has: page.locator('input[aria-label="Объём, мл"][value="50"]') })
      .last();
    page.once("dialog", (d) => void d.accept());
    await row50.getByTitle("Удалить вариант").click();
    await expect(row50.getByRole("alert")).toContainText("«50 мл» нельзя удалить: у него есть остаток 2 шт.");
    expect((await api("GET", `/admin/products/${product.id}`, admin)).variants).toContainEqual(
      expect.objectContaining({ id: vol(50).id }),
    );

    // The 100 ml has no history: it goes.
    const row100 = page
      .locator("div.rounded-xl", { has: page.locator('input[aria-label="Объём, мл"][value="100"]') })
      .last();
    page.once("dialog", (d) => void d.accept());
    await row100.getByTitle("Удалить вариант").click();
    await expect
      .poll(async () => (await api("GET", `/admin/products/${product.id}`, admin)).variants.map((v: Json) => v.id))
      .not.toContain(vol(100).id);
  });

  test("импорт: сначала проверка, остатки из файла — только по галочке", async ({ page }) => {
    const admin = await adminToken();
    const { product } = await createProduct(admin, [{ volume_ml: 50, stock: 4, retail_price: 20000 }]);
    const csv = [
      "Бренд;Название;Объём;Цена;Остаток",
      `${product.brand.name};${product.name};50;21000;9`,
    ].join("\n");
    const file = { name: "stock.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf-8") };

    await page.goto("/admin/import");
    await page.setInputFiles("input[type=file]", file);
    const importButton = page.getByRole("button", { name: "Импортировать" });
    await expect(importButton).toBeDisabled();
    // The tick is offered before the check: the check runs with it, as the import will.
    const stockBox = page.getByLabel("Записать остатки из файла");
    await expect(stockBox).not.toBeChecked();
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    const checkedNote = page.getByText(/есть колонка «Остаток»: она изменила бы остаток у 1 объёма/);
    await expect(checkedNote).toBeVisible();
    await expect(importButton).toBeEnabled();
    await expect(page.getByText("(изменится у 1 объёма)")).toBeVisible();

    // Another sheet name is another check.
    await page.getByLabel("Лист (необязательно)").fill("Лист2");
    await expect(importButton).toBeDisabled();
    await page.getByLabel("Лист (необязательно)").fill("");
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    await expect(importButton).toBeEnabled();

    // «Отмена» in the question imports nothing: the check's report stays, the price is the same.
    let asked = false;
    page.once("dialog", (d) => {
      asked = true;
      void d.dismiss();
    });
    await importButton.click();
    expect(asked).toBe(true);
    await expect(checkedNote).toBeVisible();
    await expect(importButton).toHaveText("Импортировать");
    await expect(importButton).toBeEnabled();
    expect(volume(await api("GET", `/admin/products/${product.id}`, admin), 50).retail_price).toBe(20000);

    // Without the tick the price changes, the stock doesn't.
    page.once("dialog", (d) => {
      expect(d.message()).toContain("Остатки не изменятся");
      void d.accept();
    });
    await importButton.click();
    await expect(page.getByText("Импорт выполнен.")).toBeVisible();
    await expect(page.getByText("Колонка «Остаток» не записана — остатки не изменились.")).toBeVisible();
    let v50 = volume(await api("GET", `/admin/products/${product.id}`, admin), 50);
    expect([v50.retail_price, v50.stock]).toEqual([21000, 4]);
    // Imported: the next import needs a new check.
    await expect(importButton).toBeDisabled();

    // Ticked: that needs a new check, which says the import will write the stock.
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    await expect(importButton).toBeEnabled();
    await stockBox.check();
    await expect(importButton).toBeDisabled();
    await page.getByRole("button", { name: "Проверить (без сохранения)" }).click();
    await expect(page.getByText("Импорт запишет остатки из файла: они изменятся у 1 объёма.")).toBeVisible();
    page.once("dialog", (d) => {
      expect(d.message()).toContain("Остатки из файла будут записаны");
      void d.accept();
    });
    await importButton.click();
    await expect(page.getByText("Остатки из файла записаны: изменились у 1 объёма.")).toBeVisible();
    v50 = volume(await api("GET", `/admin/products/${product.id}`, admin), 50);
    expect(v50.stock).toBe(9);
  });

  test("касса: чек переживает перезагрузку, «Очистить» спрашивает", async ({ page }) => {
    const admin = await adminToken();
    const { product } = await createProduct(admin, [{ volume_ml: 50, stock: 3, retail_price: 20000 }]);
    await page.goto("/admin/pos");
    await page.getByPlaceholder("Название, бренд или штрихкод").fill(product.name);
    await page.getByRole("button", { name: new RegExp(`${product.name}, 50 мл`) }).click();
    const line = page.locator("li", { hasText: `${product.name}, 50 мл` });
    await expect(line).toBeVisible();
    await page.getByLabel("Комментарий").fill("Подарочная упаковка");

    await page.reload();
    await expect(line).toBeVisible();
    await expect(page.getByLabel("Комментарий")).toHaveValue("Подарочная упаковка");

    page.once("dialog", (d) => void d.dismiss());
    await page.getByRole("button", { name: "Очистить", exact: true }).click();
    await expect(line).toBeVisible();
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Очистить", exact: true }).click();
    await expect(line).toHaveCount(0);
    await page.reload();
    await expect(page.getByText(/Найдите товар по названию/)).toBeVisible();
    await expect(page.getByLabel("Комментарий")).toHaveValue("");
  });
  test("касса: восстановленный чек проводится один раз", async ({ page }) => {
    const admin = await adminToken();
    const { product } = await createProduct(admin, [{ volume_ml: 50, stock: 3, retail_price: 20000 }]);
    await page.goto("/admin/pos");
    await page.getByPlaceholder("Название, бренд или штрихкод").fill(product.name);
    await page.getByRole("button", { name: new RegExp(`${product.name}, 50 мл`) }).click();
    const line = page.locator("li", { hasText: `${product.name}, 50 мл` });
    await expect(line).toBeVisible();
    await page.reload();
    await expect(line).toBeVisible();

    // The restored receipt carries its sale's key: a duplicated tab or a reload after a lost
    // answer sends the same one.
    const draft = await page.evaluate(() => window.sessionStorage.getItem("kyko.pos.receipt"));
    expect(JSON.parse(draft ?? "{}").nonce).toEqual(expect.any(String));
    const sell = page.getByRole("button", { name: /Провести продажу · / });
    await sell.click();
    const done = page.getByText(/Продажа № \d+ проведена/);
    await expect(done).toBeVisible();
    const saleId = Number((await done.innerText()).match(/№ (\d+)/)![1]);
    await expect(line).toHaveCount(0);

    // The same receipt again (as a second tab holds it): the server gives back the same sale.
    await page.evaluate((d) => window.sessionStorage.setItem("kyko.pos.receipt", d!), draft);
    await page.reload();
    await expect(line).toBeVisible();
    await sell.click();
    await expect(page.getByText(new RegExp(`Продажа № ${saleId} проведена`))).toBeVisible();
    expect(volume(await api("GET", `/admin/products/${product.id}`, admin), 50).stock).toBe(2);
  });
});
