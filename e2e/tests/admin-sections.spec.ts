import { adminToken, api, expect, loginAsAdmin, test } from "./support";

type Node = { id: number; parent_id: number | null; name: string; product_count: number };

test.describe("Админка: меню по группам, разделы, группы ароматов, конструктор главной", () => {
  test("меню разбито на группы; «Баннеры и сторис» — кнопка на «Акциях»", async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto("/admin");
    const menu = page.getByRole("complementary", { name: "Меню админки" }).getByRole("navigation");
    for (const group of ["Сегодня", "Склад", "Каталог", "Витрина", "Покупатели", "Отчёты"]) {
      await expect(menu.getByText(group, { exact: true })).toBeVisible();
    }
    for (const item of ["Обзор", "Касса", "Заказы", "Приёмка", "Пересчёт", "Товары", "Разделы", "Главная страница", "Акции"]) {
      await expect(menu.getByRole("link", { name: item, exact: true })).toBeVisible();
    }
    await expect(menu.getByRole("link", { name: "Баннеры и сторис" })).toHaveCount(0);

    await menu.getByRole("link", { name: "Акции", exact: true }).click();
    await page.getByRole("link", { name: "Баннеры и сторис" }).click();
    await expect(page).toHaveURL(/\/admin\/creatives$/);
    // The menu keeps «Акции» lit on its subpage.
    await expect(menu.getByRole("link", { name: "Акции", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("телефон: меню под кнопкой «Меню» с названием страницы", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAsAdmin(page);
    await page.goto("/admin");
    const button = page.getByRole("button", { name: /Меню · Обзор/ });
    await expect(button).toBeVisible();
    const menu = page.locator("#admin-menu");
    await expect(menu).toBeHidden();
    await button.click();
    await expect(menu).toBeVisible();
    await menu.getByRole("link", { name: "Товары", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/products/);
    // The list closes once the page changes; the button names the new page.
    await expect(menu).toBeHidden();
    await expect(page.getByRole("button", { name: /Меню · Товары/ })).toBeVisible();
  });

  test("«Перенести все товары в…» переносит товары раздела с группами", async ({ page }) => {
    const admin = await adminToken();
    const tag = `${Date.now()}`;
    let all: Node[] = await api("POST", "/admin/categories", admin, { name: `Старый ${tag}` });
    const from = all.find((c) => c.name === `Старый ${tag}`)!;
    all = await api("POST", "/admin/categories", admin, { name: `Группа ${tag}`, parent_id: from.id });
    const group = all.find((c) => c.name === `Группа ${tag}`)!;
    all = await api("POST", "/admin/categories", admin, { name: `Новый ${tag}` });
    const to = all.find((c) => c.name === `Новый ${tag}`)!;
    all = await api("POST", "/admin/categories", admin, { name: `Вторая ${tag}`, parent_id: to.id });
    const second = all.find((c) => c.name === `Вторая ${tag}`)!;
    const brand = await api("POST", "/admin/brands", admin, { name: `E2E Move ${tag}` });
    const made = [];
    for (const [name, category_id] of [
      [`Крем ${tag}`, from.id],
      [`Маска ${tag}`, group.id],
    ] as const) {
      made.push(
        await api("POST", "/admin/products", admin, {
          brand_id: brand.id,
          name,
          category_id,
          is_active: false,
          variants: [{ volume_ml: 50, stock: 0, retail_price: 5000 }],
        }),
      );
    }
    try {
      await loginAsAdmin(page);
      await page.goto("/admin/categories");
      const row = page.locator("div.flex", { has: page.getByText(`Старый ${tag}`, { exact: true }) }).last();
      // Sections start collapsed: the group shows only after «развернуть».
      await expect(page.getByText(`Группа ${tag}`, { exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: `Старый ${tag}: развернуть группы` }).click();
      await expect(page.getByText(`Группа ${tag}`, { exact: true })).toBeVisible();
      // «Развернуть все», then one section folded: the others stay open.
      await page.getByRole("button", { name: "Развернуть все" }).click();
      await expect(page.getByText(`Вторая ${tag}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: `Старый ${tag}: свернуть группы` }).click();
      await expect(page.getByText(`Группа ${tag}`, { exact: true })).toHaveCount(0);
      await expect(page.getByText(`Вторая ${tag}`, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: `Старый ${tag}: развернуть группы` }).click();

      await row.getByRole("button", { name: "Перенести все товары в…" }).click();
      const target = page.getByLabel(/Перенести 2 товара \(с группами\) в/);
      // A node inside the section is never offered.
      await expect(target.locator("option", { hasText: `Группа ${tag}` })).toHaveCount(0);
      await target.selectOption(String(to.id));
      // The question names the section by its path, without the count; same kind, no warning.
      let question = "";
      page.once("dialog", (d) => {
        question = d.message();
        void d.accept();
      });
      await page.getByRole("button", { name: "Перенести", exact: true }).click();
      await expect
        .poll(async () => {
          const now: Node[] = await api("GET", "/admin/categories", admin);
          return now.find((c) => c.id === to.id)?.product_count;
        })
        .toBe(2);
      expect(question).toBe(`Перенести 2 товара из «Старый ${tag}» в «Новый ${tag}»?`);
      for (const p of made) {
        expect((await api("GET", `/admin/products/${p.id}`, admin)).category_id).toBe(to.id);
      }
    } finally {
      for (const p of made) await api("DELETE", `/admin/products/${p.id}`, admin).catch(() => {});
      for (const id of [group.id, from.id, second.id, to.id]) await api("DELETE", `/admin/categories/${id}`, admin).catch(() => {});
    }
  });

  test("товары: «Бренд» — поиск по брендам с товарами, со счётчиком; «Раздел» без пустых", async ({ page }) => {
    const admin = await adminToken();
    const tag = `${Date.now()}`;
    const full = await api("POST", "/admin/brands", admin, { name: `E2E Полный ${tag}` });
    const empty = await api("POST", "/admin/brands", admin, { name: `E2E Пустой ${tag}` });
    const all: Node[] = await api("POST", "/admin/categories", admin, { name: `Пустой раздел ${tag}` });
    const emptySection = all.find((c) => c.name === `Пустой раздел ${tag}`)!;
    const placed: Node[] = await api("POST", "/admin/categories", admin, { name: `Свой раздел ${tag}` });
    const ownSection = placed.find((c) => c.name === `Свой раздел ${tag}`)!;
    const made = [];
    for (const [name, category_id] of [
      [`Первый ${tag}`, ownSection.id],
      [`Второй ${tag}`, undefined],
    ] as const) {
      made.push(
        await api("POST", "/admin/products", admin, {
          brand_id: full.id,
          name,
          category_id,
          is_active: false,
          variants: [{ volume_ml: 50, stock: 0, retail_price: 5000 }],
        }),
      );
    }
    try {
      await loginAsAdmin(page);
      await page.goto("/admin/products");
      // An empty section is not offered; «Без раздела» is.
      const section = page.getByLabel("Раздел", { exact: true });
      await expect(section.locator("option", { hasText: "Без раздела" })).toHaveCount(1);
      await expect(section.locator("option", { hasText: `Пустой раздел ${tag}` })).toHaveCount(0);

      const brand = page.getByRole("combobox", { name: "Бренд" });
      await brand.fill(tag);
      const list = page.getByRole("listbox", { name: "Бренды" });
      await expect(list.getByRole("option", { name: `E2E Полный ${tag} · 2` })).toBeVisible();
      // A brand with no products is not offered.
      await expect(list.getByRole("option", { name: new RegExp(`E2E Пустой ${tag}`) })).toHaveCount(0);
      await list.getByRole("option", { name: `E2E Полный ${tag} · 2` }).click();
      await expect(page).toHaveURL(new RegExp(`brand_id=${full.id}`));
      await expect(brand).toHaveValue(`E2E Полный ${tag} · 2`);
      await expect(page.getByText(`Первый ${tag}`, { exact: true }).filter({ visible: true }).first()).toBeVisible();

      // Enter right after focusing keeps the chosen brand.
      await brand.focus();
      await brand.press("Enter");
      await expect(page).toHaveURL(new RegExp(`brand_id=${full.id}`));

      await page.getByRole("button", { name: "Сбросить бренд" }).click();
      await expect(page).not.toHaveURL(/brand_id=/);
      await expect(brand).toHaveValue("");

      // Within a section the brand counts only its products.
      await section.selectOption(String(ownSection.id));
      await expect(page).toHaveURL(new RegExp(`category_id=${ownSection.id}`));
      await brand.fill(tag);
      await expect(list.getByRole("option", { name: `E2E Полный ${tag} · 1` })).toBeVisible();
      await brand.press("Escape");
    } finally {
      for (const p of made) await api("DELETE", `/admin/products/${p.id}`, admin).catch(() => {});
      for (const id of [full.id, empty.id]) await api("DELETE", `/admin/brands/${id}`, admin).catch(() => {});
      for (const id of [emptySection.id, ownSection.id]) await api("DELETE", `/admin/categories/${id}`, admin).catch(() => {});
    }
  });

  test("каталог: «Группа ароматов» с числом товаров фильтрует по `category`", async ({ page }) => {
    const filters = await api("GET", "/filters");
    const top = filters.category_counts?.[0];
    test.skip(!top, "в каталоге нет групп ароматов");
    await page.goto("/catalog");
    const check = page.getByRole("checkbox", { name: new RegExp(`^${top.name} ${top.count}$`) }).first();
    await check.check();
    await expect(page).toHaveURL(new RegExp(`category=${encodeURIComponent(top.name).replace(/%20/g, "(\\+|%20)")}`));
  });

  test("конструктор главной: «Сохранить» внизу и вопрос перед уходом", async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto("/admin/home");
    await expect(page.getByRole("link", { name: "Акции →" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Бренды →" })).toBeVisible();
    await expect(page.getByText("Изменения ещё не сохранены")).toHaveCount(0);

    const first = page.getByRole("checkbox", { name: "Показывать" }).first();
    await first.click();
    await expect(page.getByText("Изменения ещё не сохранены")).toBeVisible();

    // Declined: the page stays with the change.
    page.once("dialog", (d) => d.dismiss());
    await page.getByRole("link", { name: "Акции →" }).click();
    await expect(page).toHaveURL(/\/admin\/home$/);
    await expect(page.getByText("Изменения ещё не сохранены")).toBeVisible();

    // The browser's Back asks too; declined, the page stays with the change.
    let asked = false;
    page.once("dialog", (d) => {
      asked = true;
      void d.dismiss();
    });
    await page.evaluate(() => window.history.back());
    await expect.poll(() => asked).toBe(true);
    await expect(page).toHaveURL(/\/admin\/home$/);
    await expect(page.getByText("Изменения ещё не сохранены")).toBeVisible();

    // Back as it was: nothing to ask, and the link goes.
    await first.click();
    await expect(page.getByText("Изменения ещё не сохранены")).toHaveCount(0);
    await page.getByRole("link", { name: "Акции →" }).click();
    await expect(page).toHaveURL(/\/admin\/promotions$/);
  });
});
