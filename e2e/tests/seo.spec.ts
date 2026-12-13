import { adminToken, api, createProduct, expect, test } from "./support";

test.describe("Поисковики и превью ссылок", () => {
  test("страница товара: заголовок, описание, превью и цена для поисковиков", async ({ page }) => {
    const found = await api("GET", "/products?q=coco");
    const coco = await api("GET", `/products/${found.items[0].id}`);
    type Volume = { price: number; is_tester: boolean; is_decant?: boolean };
    // The price is quoted by the bottles: never from a tester or a 5 ml decant while there is one.
    const bottles: Volume[] = coco.variants.filter((v: Volume) => !v.is_tester && !v.is_decant);
    const prices = bottles.map((v) => v.price);
    expect(prices.length).toBeGreaterThan(0);

    // The product itself is in the server's HTML, not «Загрузка…» (prices come in the browser).
    const html = await (await page.request.get(`/products/${coco.id}`)).text();
    expect(html).toContain(`>${coco.name}</h1>`);
    expect(html).not.toContain("Загрузка…");

    await page.goto(`/products/${coco.id}`);
    await expect(page.getByRole("heading", { name: coco.name })).toBeVisible();
    // Made on the server, so search engines and messengers see it without running the page.
    await expect(page).toHaveTitle("Chanel Coco Mademoiselle EDP — Kyko");
    const meta = (selector: string) => page.locator(selector).getAttribute("content");
    expect(await meta("meta[name=description]")).toContain("цена от");
    expect(await meta("meta[property='og:title']")).toBe("Chanel Coco Mademoiselle EDP");
    expect(await meta("meta[property='og:site_name']")).toBe("Kyko");
    expect(await meta("meta[property='og:url']")).toBe(`http://localhost:3000/products/${coco.id}`);
    // Demo products have no photo: the shop's own picture stands in.
    const image = await meta("meta[property='og:image']");
    expect(image).toBe("http://localhost:3000/og.png");
    const picture = await page.request.get(image!);
    expect(picture.headers()["content-type"]).toBe("image/png");
    expect(await page.locator("link[rel=canonical]").getAttribute("href")).toBe(
      `http://localhost:3000/products/${coco.id}`,
    );

    // schema.org Product with the guest's (retail) prices in tenge.
    const blocks = await page.locator("script[type='application/ld+json']").allTextContents();
    const ld = blocks.map((b) => JSON.parse(b));
    const product = ld.find((b) => b["@type"] === "Product");
    expect(product.brand.name).toBe("Chanel");
    expect(product.offers).toMatchObject({
      "@type": "AggregateOffer",
      priceCurrency: "KZT",
      lowPrice: Math.min(...prices),
      highPrice: Math.max(...prices),
      offerCount: prices.length,
      availability: "https://schema.org/InStock",
    });
    // Nothing a retail guest must not see: no wholesale prices, no stock counts.
    expect(JSON.stringify(product)).not.toMatch(/wholesale|bulk|stock"/);
    const trail = ld.find((b) => b["@type"] === "BreadcrumbList");
    expect(trail.itemListElement.at(-1)).toMatchObject({
      name: coco.name,
      item: `http://localhost:3000/products/${coco.id}`,
    });

    // A hidden or unknown product is a real 404, not a page saying «Товар не найден» with 200.
    const gone = await page.request.get("/products/999999999");
    expect(gone.status()).toBe(404);
    expect(await gone.text()).toContain("Товар не найден");

    // No analytics counter is configured here, so no outside scripts.
    await expect(page.locator("script[src*='mc.yandex'], script[src*='googletagmanager']")).toHaveCount(0);
  });

  test("sitemap.xml и robots.txt", async ({ request }) => {
    const admin = await adminToken();
    const shown = await createProduct(admin, [{ volume_ml: 50, stock: 1, retail_price: 10000 }]);
    const hidden = await createProduct(admin, [{ volume_ml: 50, stock: 1, retail_price: 10000 }]);
    await api("PATCH", `/admin/products/${hidden.product.id}`, admin, { is_active: false });

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.ok()).toBe(true);
    const xml = await sitemap.text();
    expect(xml).toContain("<loc>http://localhost:3000/catalog</loc>");
    expect(xml).toContain(`<loc>http://localhost:3000/products/${shown.product.id}</loc>`);
    expect(xml).toContain(`brand_id=${shown.product.brand.id}</loc>`);
    expect(xml, "hidden products stay out").not.toContain(`/products/${hidden.product.id}<`);
    // The catalog's sections, each with its products.
    const sections: { id: number }[] = await api("GET", "/categories");
    expect(xml).toContain(`<loc>http://localhost:3000/catalog?category_id=${sections[0].id}</loc>`);

    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /admin");
    expect(robots).toContain("Disallow: /checkout");
    expect(robots).toContain("Sitemap: http://localhost:3000/sitemap.xml");
    // The pages read the public catalog API in the browser, so crawlers may read it too; the
    // rest of the API stays closed.
    expect(robots).toContain("Allow: /api/products");
    expect(robots).toContain("Allow: /api/categories");
    expect(robots).toContain("Disallow: /api/");
    expect(robots).not.toMatch(/Allow: \/api\/(admin|auth|orders|cart|me)/);
  });

  test("разделы, бренды и подборки: свой заголовок и канонический адрес", async ({ page }) => {
    const sections: { id: number; parent_id: number | null; name: string }[] = await api("GET", "/categories");
    const section = sections.find((c) => c.parent_id === null)!;
    const canonical = () => page.locator("link[rel=canonical]").getAttribute("href");

    // A section's tab says its name, not «Все товары»; a brand ticked on top of it points to it.
    await page.goto(`/catalog?category_id=${section.id}`);
    await expect(page).toHaveTitle(`${section.name} — Kyko`);
    await expect(page.getByRole("heading", { level: 1, name: section.name })).toBeVisible();
    expect(await canonical()).toBe(`http://localhost:3000/catalog?category_id=${section.id}`);
    await page.goto(`/catalog?category_id=${section.id}&sort=price_asc&gender=female`);
    expect(await canonical()).toBe(`http://localhost:3000/catalog?category_id=${section.id}`);

    const brands: { id: number; name: string; product_count: number }[] = await api("GET", "/brands");
    const brand = brands.find((b) => b.product_count > 0)!;
    await page.goto(`/catalog?brand_id=${brand.id}`);
    await expect(page).toHaveTitle(`${brand.name} — Kyko`);
    await expect(page.getByRole("heading", { level: 1, name: brand.name })).toBeVisible();
    expect(await canonical()).toBe(`http://localhost:3000/catalog?brand_id=${brand.id}`);

    await page.goto("/catalog?tester=true");
    await expect(page).toHaveTitle("Тестеры — Kyko");
    await page.goto("/catalog");
    await expect(page).toHaveTitle("Все товары — Kyko");
    expect(await canonical()).toBe("http://localhost:3000/catalog");

    // A section without groups shows no «Подразделы»: its siblings are other sections.
    const leaf = sections.find((c) => c.parent_id === null && !sections.some((g) => g.parent_id === c.id));
    if (leaf) {
      await page.goto(`/catalog?category_id=${leaf.id}`);
      await expect(page.getByRole("heading", { level: 1, name: leaf.name })).toBeVisible();
      await expect(page.getByLabel("Подразделы")).toHaveCount(0);
    }
  });

  test("страницы каталога — настоящие ссылки", async ({ page }) => {
    const all = await api("GET", "/products?page_size=1");
    test.skip(all.total <= 24, "one page of products");
    await page.goto("/catalog");
    const pages = page.getByRole("navigation", { name: "Страницы" });
    const second = pages.getByRole("link", { name: "2", exact: true });
    await expect(second).toHaveAttribute("href", "/catalog?page=2");
    await expect(pages.getByRole("link", { name: "Следующая страница" })).toHaveAttribute("href", "/catalog?page=2");
    await second.click();
    await expect(page).toHaveURL(/\/catalog\?page=2$/);
    await expect(pages.getByRole("link", { name: "2", exact: true })).toHaveAttribute("aria-current", "page");
    await expect
      .poll(() => page.locator("link[rel=canonical]").getAttribute("href"))
      .toBe("http://localhost:3000/catalog?page=2");
  });
});
