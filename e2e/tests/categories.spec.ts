import { adminToken, api, expect, loginAsAdmin, test } from "./support";

type Node = { id: number; parent_id: number | null; name: string; kind: string };

async function tree(admin: string): Promise<Node[]> {
  return api("GET", "/admin/categories", admin);
}

function find(all: Node[], section: string, group?: string): Node {
  const top = all.find((c) => c.parent_id === null && c.name === section)!;
  return group ? all.find((c) => c.parent_id === top.id && c.name === group)! : top;
}

test.describe("Разделы каталога", () => {
  test("разделы с главной и «Все категории»: раздел показывает свои группы и товары", async ({ page }) => {
    const admin = await adminToken();
    const all = await tree(admin);
    const lips = find(all, "Макияж", "Губы");
    const tag = `${Date.now()}`;
    const brand = await api("POST", "/admin/brands", admin, { name: `E2E Makeup ${tag}` });
    const lipstick = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: `Помада ${tag}`,
      category_id: lips.id,
      is_active: true,
      variants: [{ volume_ml: 4, stock: 3, retail_price: 9000 }],
    });
    try {
      await page.goto("/");
      // Sections other than perfume sit next to «Для неё», «Тестеры»… in «С чего начнём?».
      const start = page.getByRole("navigation", { name: "С чего начнём" });
      await expect(start.getByRole("link", { name: /^Для неё/ })).toBeVisible();
      await expect(start.getByRole("link", { name: /^Макияж/ })).toBeVisible();

      // A section's tile opens its groups as cards, as on Kaspi (`?parent=`), «Все товары» first.
      await start.getByRole("link", { name: /^Макияж/ }).click();
      await expect(page).toHaveURL(new RegExp(`/categories\\?parent=${find(all, "Макияж").id}$`));
      await expect(page.getByRole("heading", { level: 1, name: "Макияж" })).toBeVisible();
      const cards = page.getByRole("navigation", { name: "Категории" });
      await expect(cards.getByRole("link", { name: "Губы" })).toBeVisible();
      await expect(cards.getByRole("link", { name: /^Все товары/ })).toBeVisible();

      // «Все категории» opens the catalog's first level: «Для кого», the perfume rows, and the
      // other sections folded; a section with groups opens in place.
      await page.goto("/");
      await page.getByRole("link", { name: "Все категории →" }).click();
      await expect(page).toHaveURL(/\/categories$/);
      await expect(page.getByRole("heading", { level: 1, name: "Каталог" })).toBeVisible();
      const makeup = page.locator("details", { has: page.locator("summary", { hasText: "Макияж" }) });
      await expect(makeup.getByRole("link", { name: /^Губы/ })).toBeHidden();
      await makeup.locator("summary").click();
      await expect(makeup.getByRole("link", { name: /^Губы/ })).toBeVisible();
      await makeup.getByRole("link", { name: /^Все товары раздела/ }).click();
      await expect(page).toHaveURL(new RegExp(`/catalog\\?category_id=${find(all, "Макияж").id}$`));
      await expect(page.getByRole("heading", { level: 1, name: "Макияж" })).toBeVisible();
      const groups = page.getByLabel("Подразделы");
      await expect(groups.getByRole("link", { name: "Губы" })).toBeVisible();
      await expect(page.getByText(`Помада ${tag}`)).toBeVisible();
      // A cosmetics section has no «Для кого»: its products have no gender.
      await expect(page.getByText("Для кого")).toHaveCount(0);

      await groups.getByRole("link", { name: "Губы" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Губы" })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Разделы" })).toContainText("Каталог / Макияж");
      // The trail starts at the catalog's sections, as «Каталог» in the header does.
      await expect(
        page.getByRole("navigation", { name: "Разделы" }).getByRole("link", { name: "Каталог" }),
      ).toHaveAttribute("href", "/categories");

      // The product's page leads back to its section.
      await page.getByText(`Помада ${tag}`).click();
      await expect(page.getByRole("link", { name: "Губы" }).first()).toBeVisible();
    } finally {
      // A product with stock is refused (it is hidden instead, as the admin panel says).
      await api("DELETE", `/admin/products/${lipstick.id}`, admin)
        .catch(() => api("PATCH", `/admin/products/${lipstick.id}`, admin, { is_active: false }))
        .catch(() => {});
    }
  });

  test("корень каталога: «Для кого», парфюмерия раскрыта, бренды и все товары", async ({ page }) => {
    await page.goto("/categories");
    await expect(page.getByRole("heading", { level: 1, name: "Каталог" })).toBeVisible();
    // Gender is the perfume catalog's filter, with its count: not a copy of the tree.
    const who = page.getByRole("region", { name: "Для кого" });
    const her = who.getByRole("link", { name: /^Для неё/ });
    await expect(her).toBeVisible();
    await expect(her).toContainText(/\d+ аромат/);
    await expect(her).toHaveAttribute("href", "/catalog?gender=female");
    // The perfume rows lead, open from the start; every list starts with all of its products.
    const perfume = page.locator("details[open]", { has: page.locator("summary", { hasText: "Парфюмерия" }) });
    const everything = perfume.getByRole("link", { name: /^Все ароматы/ });
    await expect(everything).toBeVisible();
    await expect(everything).toContainText(/\d+/);
    await expect(perfume.getByRole("link", { name: /^Тестеры/ })).toContainText("дешевле флакона");
    const tree = page.getByRole("navigation", { name: "Категории" });
    await expect(tree.getByRole("link", { name: "Все бренды", exact: true })).toHaveAttribute("href", "/brands");
    await expect(tree.getByRole("link", { name: "Все товары", exact: true })).toHaveAttribute("href", "/catalog");

    await her.click();
    await expect(page).toHaveURL(/\/catalog\?gender=female$/);

    // «Все ароматы» is the perfume section's products.
    await page.goto("/categories");
    await page.getByRole("link", { name: /^Все ароматы/ }).click();
    await expect(page).toHaveURL(/\/catalog\?category_id=\d+$/);
  });

  test("«Каталог» в шапке открывает разделы, все товары остаются по /catalog", async ({ page }) => {
    await page.goto("/");
    const menu = page.getByRole("navigation", { name: "Меню магазина" });
    // One entry for the catalog: «Категории» was the same page under another name.
    await expect(menu.getByRole("link", { name: "Категории" })).toHaveCount(0);
    await menu.getByRole("link", { name: "Каталог", exact: true }).click();
    await expect(page).toHaveURL(/\/categories$/);
    await expect(page.getByRole("heading", { level: 1, name: "Каталог" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Для кого" })).toBeVisible();

    // Old links to every product still open the product grid.
    await page.goto("/catalog");
    await expect(page.getByRole("heading", { level: 1, name: "Каталог" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Для кого" })).toHaveCount(0);
  });

  test("админка: раздел у товара и группа в «Разделах»", async ({ page }) => {
    const admin = await adminToken();
    await loginAsAdmin(page);

    // A new product starts as a perfume; a cosmetics section hides the perfume fields.
    await page.goto("/admin/products/new");
    // Exact: «Показать все разделы» beside it has «раздел» in its label too.
    const section = page.getByRole("combobox", { name: "Раздел", exact: true });
    await expect(section.locator("option:checked")).toHaveText(/^Парфюмерия( · \d+)?$/);
    await expect(page.getByLabel("Группа ароматов")).toBeVisible();
    // Only the sections with products are offered, with their counts; the empty ones on request.
    for (const option of await section.locator("option").allTextContents()) {
      if (option.startsWith("—")) continue;
      expect(option).toMatch(/ · \d+$/);
    }
    await page.getByLabel(/Показать все разделы/).check();
    const lips = section.locator("option", { hasText: /^Макияж \/ Губы( · \d+)?$/ });
    await section.selectOption((await lips.getAttribute("value"))!);
    await expect(page.getByLabel("Группа ароматов")).toHaveCount(0);

    // A group added in «Разделы» can be renamed and deleted while it is empty.
    const name = `Тушь ${Date.now()}`;
    await page.goto("/admin/categories");
    const makeup = page.locator(".card").filter({ hasText: "Макияж" }).first();
    await makeup.getByRole("button", { name: "+ Группа" }).first().click();
    await page.getByLabel(/Новая группа в «Макияж»/).fill(name);
    await page.getByRole("button", { name: "Добавить", exact: true }).click();
    await expect(page.getByText(name)).toBeVisible();
    const created = (await tree(admin)).find((c) => c.name === name)!;
    expect(created.parent_id).toBe(find(await tree(admin), "Макияж").id);
    page.once("dialog", (d) => d.accept());
    await page
      .locator("div.flex", { hasText: name })
      .last()
      .getByRole("button", { name: "Удалить" })
      .click();
    await expect(page.getByText(name)).toHaveCount(0);
  });
});
