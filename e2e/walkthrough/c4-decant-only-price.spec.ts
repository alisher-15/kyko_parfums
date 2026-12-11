import { DECANT_PRICES, adminToken, api, decantVolumes, expect, newBrand, note, openApp, shot, showDecants, test } from "./kit";

// Change 4: a product sold only in decants (bottle hidden or absent, decants on sale) shows the
// decant price («от …») instead of «Цена по запросу»: in the list, on the card, on the page.

const FROM = /от\s*3[\s  ]?500/;

test("4. Товар только в распивах: «от …» вместо «Цена по запросу»", async ({ page, newPage }) => {
  test.setTimeout(300_000);
  const admin = await adminToken();
  await showDecants(admin, true);
  const brand = await newBrand(admin, "Только Распив");
  // Bottle hidden (inactive) + decants.
  const hidden = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: "Chance Tendre Распив",
    image_url: "/bottles/chanel-chance-eau-tendre.jpg",
    is_active: true,
    variants: [{ volume_ml: 100, retail_price: 61000, stock: 0, is_active: false }, ...decantVolumes("generic")],
  });
  // No bottle at all, decants only.
  const only = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: "Allure Sport Распив",
    image_url: "/bottles/chanel-allure-sport.jpg",
    is_active: true,
    variants: decantVolumes("generic"),
  });

  await test.step("API: «от» цена — самый дешёвый распив", async () => {
    for (const p of [hidden, only]) {
      const list = await api("GET", `/products?brand_id=${brand.id}&page_size=10`);
      const item = list.items.find((i: { id: number }) => i.id === p.id);
      const detail = await api("GET", `/products/${p.id}`);
      note(`API ${p.name}: список min_price=${item?.min_price}, volumes=${JSON.stringify(item?.volumes)}, decant=${JSON.stringify(item?.decant)}; страница min_price=${detail.min_price}`);
      expect.soft(Number(item?.min_price), `${p.name} list price`).toBe(DECANT_PRICES[3]);
      expect.soft(Number(detail.min_price), `${p.name} page price`).toBe(DECANT_PRICES[3]);
    }
  });

  await test.step("сайт, компьютер: список бренда и страницы товаров", async () => {
    await page.goto(`/catalog?brand_id=${brand.id}`);
    await page.waitForLoadState("networkidle");
    await shot(page, "c4-01-site-desktop-list");
    const cards = page.locator("a[href^='/products/']");
    const text = (await page.locator("main").innerText()).replace(/\s+/g, " ");
    note(`сайт, список: «по запросу» встречается ${(text.match(/Цена по запросу/g) ?? []).length} раз; «от 3 500» ${(text.match(FROM) ?? []).length ? "есть" : "нет"}; ссылок на товары ${await cards.count()}`);
    expect.soft(text, "no «Цена по запросу» in the list").not.toContain("Цена по запросу");
    expect.soft(text).toMatch(FROM);
    expect.soft(text, "the card names the decant sizes").toMatch(/распив 3 \/ 5 \/ 10 мл/);

    for (const [p, name] of [
      [hidden, "c4-02-site-desktop-page-hidden-bottle"],
      [only, "c4-03-site-desktop-page-decants-only"],
    ] as const) {
      await page.goto(`/products/${p.id}`);
      await page.waitForLoadState("networkidle");
      await shot(page, name);
      const body = (await page.locator("main").innerText()).replace(/\s+/g, " ");
      note(`сайт, страница ${p.name}: «Цена по запросу» ${body.includes("Цена по запросу") ? "ЕСТЬ" : "нет"}; цены: ${(body.match(/\d[\d\s  ]*₸/g) ?? []).slice(0, 6).join(" | ")}`);
      expect.soft(body).not.toContain("Цена по запросу");
    }
    await page.goto(`/catalog?decant=true`);
    await page.waitForLoadState("networkidle");
    await shot(page, "c4-04-site-desktop-decant-filter-with-decant-only");
  });

  await test.step("сайт, телефон 390×844", async () => {
    const m = await newPage({ phone: true });
    await m.goto(`/catalog?brand_id=${brand.id}`);
    await m.waitForLoadState("networkidle");
    await shot(m, "c4-05-site-phone-list");
    await m.goto(`/products/${only.id}`);
    await m.waitForLoadState("networkidle");
    await shot(m, "c4-06-site-phone-page-decants-only");
    await m.evaluate(() => window.scrollBy(0, 500));
    await shot(m, "c4-07-site-phone-page-decants-only-price");
  });

  await test.step("приложение: список бренда, поиск и экран товара", async () => {
    const m = await newPage({ phone: true });
    await openApp(m, `/collection?brand_id=${brand.id}&title=${encodeURIComponent(brand.name)}`);
    await m.waitForTimeout(1500);
    await shot(m, "c4-08-app-brand-list");
    const text = (await m.locator("body").innerText()).replace(/\s+/g, " ");
    note(`приложение, список бренда: «Цена по запросу» ${text.includes("Цена по запросу") ? "ЕСТЬ" : "нет"}; «от 3 500» ${FROM.test(text) ? "есть" : "нет"}; «распив 3 / 5 / 10 мл» ${/распив 3 \/ 5 \/ 10 мл/.test(text) ? "есть" : "нет"}`);
    expect.soft(text).not.toContain("Цена по запросу");
    expect.soft(text).toMatch(FROM);

    await openApp(m, `/catalog?q=${encodeURIComponent("Распив")}`);
    await m.waitForTimeout(1500);
    await shot(m, "c4-09-app-catalog-search");

    for (const [p, name] of [
      [only, "c4-10-app-page-decants-only"],
      [hidden, "c4-11-app-page-hidden-bottle"],
    ] as const) {
      await openApp(m, `/product/${p.id}`);
      await expect(m.getByText(p.name).first()).toBeVisible({ timeout: 30_000 });
      await shot(m, name);
      const price = await m.getByTestId("product-price").first().innerText().catch(() => "—");
      note(`приложение, экран ${p.name}: цена «${price}»`);
    }
  });
});
