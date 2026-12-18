import { api, expect, test } from "./support";

// Live search, as in Kaspi: suggestions while typing, «Вы искали» and the top brands before that.

test("поиск в шапке подсказывает бренды и товары и помнит запрос", async ({ page }) => {
  const chanel = await api("GET", "/products?q=chanel");
  expect(chanel.total).toBeGreaterThan(0);
  await page.goto("/catalog");
  const field = page.getByRole("banner").getByPlaceholder("Поиск по аромату или бренду");
  await field.fill("шанел");

  // The brand with its count, the products with their prices, and the whole list.
  const dropdown = page.getByRole("banner").getByRole("search");
  await expect(dropdown.getByRole("link", { name: /^Chanel\s*·\s*\d+$/ })).toBeVisible();
  const first = chanel.items[0];
  await expect(dropdown.getByRole("link", { name: new RegExp(first.name) })).toContainText("от");
  await dropdown.getByRole("link", { name: /^(Показать все|Открыть в каталоге)/ }).click();
  await page.waitForURL(/\/catalog\?q=/);
  expect(decodeURIComponent(page.url())).toContain("q=шанел");

  // Back in the field: the search is in «Вы искали», and «Очистить» forgets it.
  await field.fill("");
  await field.focus();
  await expect(dropdown.getByText("Вы искали")).toBeVisible();
  await dropdown.getByRole("button", { name: "шанел" }).click();
  await expect(field).toHaveValue("шанел");
  await field.fill("");
  await dropdown.getByRole("button", { name: "Очистить" }).click();
  await expect(dropdown.getByText("Вы искали")).toHaveCount(0);
  await expect(dropdown.getByText("Популярные бренды")).toBeVisible();

  // Escape closes the dropdown.
  await field.press("Escape");
  await expect(dropdown.getByText("Популярные бренды")).toHaveCount(0);
});

test.describe("на телефоне", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("поле на главной открывает экран поиска с подсказками", async ({ page }) => {
    const sauvage = (await api("GET", "/products?q=sauvage")).items[0];
    await page.goto("/");
    await page.getByRole("main").getByRole("search").click();
    await page.waitForURL("**/search");
    const field = page.getByRole("main").getByLabel("Поиск по аромату или бренду");
    await expect(field).toBeFocused();
    await expect(page.getByText("Популярные бренды")).toBeVisible();

    await field.fill("sauv");
    await page.getByRole("link", { name: new RegExp(sauvage.name) }).click();
    await page.waitForURL(`**/products/${sauvage.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(sauvage.name);

    // A typo: no exact match, the similar products are shown at once under a note.
    await page.goto("/search");
    await page.getByRole("main").getByLabel("Поиск по аромату или бренду").fill("savage");
    await expect(page.getByText("Точных совпадений нет. Возможно, вы искали:")).toBeVisible();
    await expect(page.getByRole("main").getByRole("link", { name: /Sauvage/ }).first()).toBeVisible();
    await expect(page.getByText("Ничего не нашли по «savage».")).toHaveCount(0);

    // Nothing found: a question in WhatsApp about what was typed.
    await page.goto("/search");
    const nonsense = `несуществующий${Date.now()}`;
    await page.getByRole("main").getByLabel("Поиск по аромату или бренду").fill(nonsense);
    await expect(page.getByText(`Ничего не нашли по «${nonsense}».`)).toBeVisible();
    const ask = page.getByRole("link", { name: "Спросить в WhatsApp" });
    await expect(ask).toHaveAttribute("href", /^https:\/\/wa\.me\/77474848194\?text=/);
    expect(decodeURIComponent((await ask.getAttribute("href")) ?? "")).toContain(`«${nonsense}»`);

    // A link with a query opens the screen with it typed in and its results.
    await page.goto("/search?q=sauvage");
    await expect(page.getByRole("main").getByLabel("Поиск по аромату или бренду")).toHaveValue("sauvage");
    await expect(page.getByRole("main").getByRole("link", { name: /Sauvage/ }).first()).toBeVisible();
  });
});
