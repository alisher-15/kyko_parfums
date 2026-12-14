import { adminToken, api, createProduct, expect, loginAsAdmin, newCustomer, placeOrder, test } from "./support";

test("новинка: галочка в карточке товара ставит его в «Выбор Kyko»", async ({ page, openPage }) => {
  const admin = await adminToken();
  const { product } = await createProduct(admin, [{ volume_ml: 50, stock: 5, retail_price: 30000 }]);
  try {
    await loginAsAdmin(page);
    await page.goto(`/admin/products/${product.id}`);
    await page.getByLabel(/^Выбор Kyko/).check();
    await page.getByRole("button", { name: "Сохранить изменения" }).click();
    await expect.poll(async () => (await api("GET", `/admin/products/${product.id}`, admin)).is_new).toBe(true);
    await expect(page.getByLabel(/^Выбор Kyko/)).toBeChecked();

    const guest = await openPage();
    await guest.goto("/");
    const block = guest.locator("section", { has: guest.getByRole("heading", { name: "Выбор Kyko" }) });
    const card = block.locator(`a[href='/products/${product.id}']`);
    await expect(card).toBeVisible();
    await expect(card.getByText("Выбор Kyko")).toBeVisible();
    await block.getByRole("link", { name: "Все →", exact: true }).click();
    await expect(guest.getByRole("heading", { name: "Выбор Kyko", level: 1 })).toBeVisible();
    await expect(guest.locator(`a[href='/products/${product.id}']`).first()).toBeVisible();
  } finally {
    await api("PATCH", `/admin/products/${product.id}`, admin, { is_new: false });
  }
});

test("акция: баннер, скидка в карточке и корзине, заказ и касса", async ({ page, openPage }) => {
  const admin = await adminToken();
  const { product, volume } = await createProduct(admin, [
    { volume_ml: 50, stock: 20, retail_price: 30000, wholesale_price: 26000, bulk_price: 22000 },
  ]);
  const v50 = volume(50);
  const title = `Акция E2E ${Date.now()}`;
  let promotionId = 0;
  try {
    await test.step("админ заводит акцию −20% на товар", async () => {
      await loginAsAdmin(page);
      await page.goto("/admin/promotions/new");
      await page.getByLabel("Название").fill(title);
      await page.getByLabel("Текст на баннере").fill("Только на этой неделе");
      await page.getByLabel("Скидка, %").fill("20");
      await page.getByPlaceholder("Найти товар: название или бренд").fill(product.name);
      // A found product shows its volumes and price: two products of one name differ by them.
      const option = page.getByRole("button", { name: new RegExp(product.name) });
      await expect(option).toContainText(/50 мл · от 30\s000/);
      await option.click();
      await page.getByRole("button", { name: "Создать акцию" }).click();
      await page.waitForURL(/\/admin\/promotions\/\d+$/);
      promotionId = Number(new URL(page.url()).pathname.split("/").pop());
      await expect(page.getByText("Идёт").first()).toBeVisible();
    });

    const guest = await openPage();
    await test.step("гость: баннер на главной ведёт к товарам акции", async () => {
      await guest.goto("/");
      const banner = guest.locator(`a[href='/catalog?promotion_id=${promotionId}']`);
      await expect(banner).toContainText(title);
      await expect(banner).toContainText("−20%");
      await banner.click();
      await expect(guest.getByRole("heading", { name: title })).toBeVisible();
      const card = guest.locator(`a[href='/products/${product.id}']`).first();
      await expect(card).toContainText("−20%");
      await expect(card).toContainText(/24\s000/);
    });

    await test.step("карточка товара и корзина считают цену по акции", async () => {
      await guest.goto(`/products/${product.id}`);
      await expect(guest.getByText("Акция −20%")).toBeVisible();
      await expect(guest.getByText(`«${title}»`)).toBeVisible();
      await guest.getByRole("button", { name: "В корзину" }).click();
      await guest.goto("/cart");
      await expect(guest.getByText(`Акция «${title}»`)).toBeVisible();
      await expect(guest.getByText(/24\s000/).first()).toBeVisible();
    });

    await test.step("заказ запоминает акцию, оптовик платит меньшую цену, касса тоже", async () => {
      const buyer = await newCustomer("promo");
      const order = await placeOrder(buyer.token, [{ variant_id: v50.id, quantity: 1 }]);
      expect(order.items[0]).toMatchObject({ price_applied: 24000, list_price: 30000, promotion_title: title });

      const wholesale = await newCustomer("promo-wh", "wholesale");
      const seen = await api("GET", `/products/${product.id}`, wholesale.token);
      expect(seen.variants[0]).toMatchObject({ price: 24000, price_tier: "wholesale" });

      const till = await api("POST", "/admin/store/quote", admin, {
        items: [{ variant_id: v50.id, quantity: 1, discount_percent: 5 }],
      });
      expect(till.lines[0]).toMatchObject({ unit_price: 24000, promotion_title: title });
    });

    await test.step("выключенная акция пропадает с сайта", async () => {
      await page.getByLabel("Включена").uncheck();
      await page.getByRole("button", { name: "Сохранить акцию" }).click();
      await expect(page.getByText("Выключена").first()).toBeVisible();
      expect((await api("GET", `/products/${product.id}`)).variants[0]).toMatchObject({ price: 30000, deal: null });
      await guest.goto("/");
      await expect(guest.getByRole("heading", { name: "С чего начнём?" })).toBeVisible();
      await expect(guest.locator(`a[href='/catalog?promotion_id=${promotionId}']`)).toHaveCount(0);
    });
  } finally {
    if (promotionId) await api("DELETE", `/admin/promotions/${promotionId}`, admin).catch(() => {});
  }
});

test("баннеры акций — лента карточек вверху главной, видно несколько сразу", async ({ page }) => {
  const admin = await adminToken();
  const ids: number[] = [];
  const titles: string[] = [];
  try {
    for (const n of [1, 2]) {
      titles.push(`Баннер E2E ${n} ${Date.now()}`);
      const created = await api("POST", "/admin/promotions", admin, {
        title: titles[n - 1],
        all_products: true,
        is_active: true,
        // The second one is a finished banner: its text is on the picture.
        ...(n === 2 ? { image_url: "/bottles/adidas-ice-dive.jpg", image_only: true } : {}),
      });
      ids.push(created.id);
    }
    await page.goto("/");
    const row = page.getByRole("region", { name: "Баннеры акций" });
    const plain = row.locator(`a[href='/catalog?promotion_id=${ids[0]}']`);
    const finished = row.locator(`a[href='/catalog?promotion_id=${ids[1]}']`);
    // The site writes the title over a banner; a finished one is the picture alone, the title
    // being its alt text.
    await expect(plain).toContainText(titles[0]);
    await expect(finished.getByRole("img", { name: titles[1] })).toBeAttached();
    await expect(finished).not.toContainText(titles[1]);
    // Several at once, on a phone too: both cards are on the screen side by side.
    await expect(plain).toBeInViewport();
    await expect(finished).toBeInViewport();
    const [a, b] = [await plain.boundingBox(), await finished.boundingBox()];
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
    expect(a!.width / a!.height).toBeCloseTo(1.5, 1);
  } finally {
    for (const id of ids) await api("DELETE", `/admin/promotions/${id}`, admin).catch(() => {});
  }
});


test("готовый баннер с точкой вместо названия читается как «Акция»", async ({ page }) => {
  const admin = await adminToken();
  // The owner types «.» when the text is on the picture.
  const created = await api("POST", "/admin/promotions", admin, {
    title: ".",
    all_products: true,
    is_active: true,
    image_url: "/bottles/adidas-ice-dive.jpg",
    image_only: true,
  });
  try {
    await page.goto("/");
    const banner = page
      .getByRole("region", { name: "Баннеры акций" })
      .locator(`a[href='/catalog?promotion_id=${created.id}']`);
    await expect(banner.getByRole("img", { name: "Акция", exact: true })).toBeAttached();
    await banner.click();
    await expect(page.getByRole("heading", { level: 1, name: "Акция", exact: true })).toBeVisible();
    await expect(page).toHaveTitle("Акция — Kyko");
  } finally {
    await api("DELETE", `/admin/promotions/${created.id}`, admin).catch(() => {});
  }
});
