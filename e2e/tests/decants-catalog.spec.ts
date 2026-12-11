import { adminToken, api, expect, test, type Json } from "./support";

// Decants in the catalog, as testers are: `/catalog?decant=true`, the «Распивы» filter, the home
// tile and block, the «Распив» badge and the «распив 3 / 5 / 10 мл» line on cards. A product sold
// only in decants is priced by its cheapest decant everywhere, never «Цена по запросу».

/** Turn `show_decants` on for the test and give back a function that restores the old value. */
async function showDecants(admin: string): Promise<() => Promise<void>> {
  const before = await api("GET", "/admin/settings/pricing", admin);
  await api("PUT", "/admin/settings/pricing", admin, { ...before, show_decants: true });
  return async () => {
    const now = await api("GET", "/admin/settings/pricing", admin);
    await api("PUT", "/admin/settings/pricing", admin, { ...now, show_decants: before.show_decants });
  };
}

/** Take the test's products off the shop, so later specs' catalog pages don't see them. */
async function hide(admin: string, ...products: (Json | undefined)[]): Promise<void> {
  for (const p of products) if (p) await api("PATCH", `/admin/products/${p.id}`, admin, { is_active: false });
}

/** A fresh brand for the test's products, so `brand_id` keeps other specs' products out. */
async function newBrand(admin: string, tag: string): Promise<Json> {
  return api("POST", "/admin/brands", admin, { name: `E2E Decant House ${tag}` });
}

const decantSizes = (prices: [number, number, number]) =>
  ([3, 5, 10] as const).map((ml, i) => ({ volume_ml: ml, stock: 10, retail_price: prices[i], is_decant: true }));

const tagNow = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

test("распивы в каталоге: фильтр, значок «Распив», цена распива, плитка и блок на главной", async ({ page }) => {
  const admin = await adminToken();
  const restore = await showDecants(admin);
  let product: Json | undefined;
  try {
    const tag = tagNow();
    const brand = await newBrand(admin, tag);
    product = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: `Decant Bottle ${tag}`,
      is_active: true,
      variants: [{ volume_ml: 100, stock: 5, retail_price: 58700 }, ...decantSizes([3470, 5230, 9180])],
    });
    const card = page.locator(`a[href="/products/${product!.id}"]`);

    await test.step("/catalog?decant=true: значок, самый дешёвый распив и размеры", async () => {
      await page.goto(`/catalog?decant=true&brand_id=${brand.id}`);
      await expect(page.getByRole("heading", { level: 1, name: "Распивы" })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: "Распивы", exact: true })).toBeChecked();
      await expect(card).toHaveCount(1);
      await expect(card.getByText("Распив", { exact: true })).toBeVisible();
      await expect(card).toContainText(/от\s*3\s?470\s*₸/);
      await expect(card).toContainText("распив 3 / 5 / 10 мл");
      await expect(card).not.toContainText(/58\s?700/);
    });

    await test.step("фильтр «Распивы» из каталога", async () => {
      await page.goto(`/catalog?brand_id=${brand.id}`);
      // Without the filter: the bottle's price, no badge.
      await expect(card).toContainText(/от\s*58\s?700\s*₸/);
      await expect(card.getByText("Распив", { exact: true })).toHaveCount(0);
      const filter = page.getByRole("checkbox", { name: "Распивы", exact: true });
      await expect(filter).not.toBeChecked();
      await filter.click();
      await expect(filter).toBeChecked();
      await page.waitForURL(/[?&]decant=true/);
      await expect(page.getByRole("heading", { level: 1, name: "Распивы" })).toBeVisible();
      await expect(card.getByText("Распив", { exact: true })).toBeVisible();
      await expect(card).toContainText(/от\s*3\s?470\s*₸/);
      await expect(card).toContainText("распив 3 / 5 / 10 мл");
    });

    await test.step("главная: плитка «Распивы» и блок «Распивы — попробовать аромат»", async () => {
      await page.goto("/");
      const start = page.getByRole("navigation", { name: "С чего начнём" });
      const tile = start.locator('a[href="/catalog?decant=true"]');
      await tile.scrollIntoViewIfNeeded();
      await expect(tile).toBeVisible();
      await expect(tile).toContainText("Распивы");
      await expect(page.getByText("Распивы — попробовать аромат")).toBeVisible();
      await tile.click();
      await page.waitForURL(/\/catalog\?decant=true$/);
      await expect(page.getByRole("heading", { level: 1, name: "Распивы" })).toBeVisible();
    });
  } finally {
    await hide(admin, product);
    await restore();
  }
});

test("товар только в распивах: «от» цена самого дешёвого распива, страница открыта на нём, фильтр цены", async ({
  page,
}) => {
  const admin = await adminToken();
  const restore = await showDecants(admin);
  let only: Json | undefined;
  let bottled: Json | undefined;
  try {
    const tag = tagNow();
    const brand = await newBrand(admin, tag);
    // The bottle is hidden: the product is sold only in decants.
    only = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: `Decant Only ${tag}`,
      is_active: true,
      variants: [{ volume_ml: 100, stock: 0, retail_price: 61300, is_active: false }, ...decantSizes([3640, 5410, 9870])],
    });
    // A product with its bottle on sale, in the same brand: the price filter goes by the bottle.
    bottled = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: `Decant Plus Bottle ${tag}`,
      is_active: true,
      variants: [{ volume_ml: 100, stock: 5, retail_price: 57900 }, ...decantSizes([3320, 5170, 9040])],
    });
    const card = page.locator(`a[href="/products/${only!.id}"]`);
    const bottledCard = page.locator(`a[href="/products/${bottled!.id}"]`);
    const cheapest = /от\s*3\s?640\s*₸/;

    await test.step("карточка в каталоге: «от 3 640 ₸», не «Цена по запросу»", async () => {
      await page.goto(`/catalog?brand_id=${brand.id}`);
      await expect(card).toContainText(cheapest);
      await expect(card).not.toContainText("Цена по запросу");
      await expect(bottledCard).toContainText(/от\s*57\s?900\s*₸/);
      await page.goto(`/catalog?decant=true&brand_id=${brand.id}`);
      await expect(card).toContainText(cheapest);
      await expect(card.getByText("Распив", { exact: true })).toBeVisible();
      await expect(card).not.toContainText("Цена по запросу");
    });

    await test.step("страница товара открыта на самом дешёвом распиве", async () => {
      await page.goto(`/products/${only!.id}`);
      await expect(page.getByRole("button", { name: /^Распив/ })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: /^Товар/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^3 мл/ })).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("span.text-3xl")).toHaveText(/^3\s?640\s*₸$/);
      await expect(page.locator("main")).not.toContainText("Цена по запросу");
    });

    await test.step("фильтр «Цена до» находит товар по цене распива", async () => {
      await page.goto(`/catalog?brand_id=${brand.id}`);
      await expect(bottledCard).toBeVisible();
      const upTo = page.getByPlaceholder("до", { exact: true });
      await upTo.fill("4000");
      await upTo.press("Enter");
      await page.waitForURL(/[?&]max_price=4000/);
      await expect(card).toBeVisible();
      await expect(card).toContainText(cheapest);
      // The other product's bottle is 57 900 ₸: its 3 320 ₸ decant doesn't bring it under 4 000.
      await expect(bottledCard).toHaveCount(0);
    });
  } finally {
    await hide(admin, only, bottled);
    await restore();
  }
});
