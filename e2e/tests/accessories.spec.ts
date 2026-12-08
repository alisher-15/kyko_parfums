import { adminToken, api, expect, loginAsAdmin, test } from "./support";

test("аксессуары: товар без объёма с вариантами по цвету, в админке, на витрине и в заказе", async ({
  page,
}) => {
  const admin = await adminToken();
  const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const brand = await api("POST", "/admin/brands", admin, { name: `E2E Bags ${tag}` });
  const sections = await api("GET", "/admin/categories", admin);
  const accessories = sections.find((c: { name: string; parent_id: number | null }) => c.name === "Аксессуары" && c.parent_id === null);
  expect(accessories.kind).toBe("accessories");

  await loginAsAdmin(page);
  await page.setViewportSize({ width: 1200, height: 860 });

  // A bag without a volume: the form of its section asks for a colour, not for ml.
  const product = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: `Косметичка ${tag}`,
    category_id: accessories.id,
  });
  await page.goto(`/admin/products/${product.id}`);
  const field = (label: string | RegExp) => page.getByLabel(label).filter({ visible: true }).last();
  await expect(page.getByRole("heading", { name: "Варианты, цены и остатки" })).toBeVisible();
  await expect(page.getByLabel("Объём, мл")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Тестер" })).toHaveCount(0);

  for (const [option, price] of [
    ["Чёрная", "9000"],
    ["Бежевая", "9500"],
  ]) {
    await field("Вариант").fill(option);
    await field("Остаток, шт.").fill("5");
    await field(/^Розница/).fill(price);
    await page.getByRole("button", { name: "Добавить", exact: true }).click();
    const added = option === "Чёрная" ? 1 : 2;
    await expect
      .poll(async () => (await api("GET", `/admin/products/${product.id}`, admin)).variants.length)
      .toBe(added);
    // The page reloads the variants and gives the new one a fresh form: wait for it, or the next
    // value is typed into the form that is about to be replaced.
    await expect(page.getByRole("textbox", { name: "Вариант" }).filter({ visible: true })).toHaveCount(
      added + 1,
    );
  }
  const saved = await api("GET", `/admin/products/${product.id}`, admin);
  expect(saved.variants.map((v: { option: string; volume_ml: number | null }) => [v.volume_ml, v.option]).sort()).toEqual([
    [null, "Бежевая"],
    [null, "Чёрная"],
  ]);

  // The shop: options instead of volumes.
  await page.goto(`/products/${product.id}`);
  await expect(page.getByText("Вариант", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Чёрная/ })).toBeVisible();
  await page.getByRole("button", { name: /^Бежевая/ }).click();
  await expect(page.getByText("9 500", { exact: false }).first()).toBeVisible();
  await expect(page.getByText(/мл/)).toHaveCount(0);
  await page.getByRole("button", { name: "В корзину" }).first().click();
  await page.goto("/cart");
  await expect(page.getByText("Бежевая")).toBeVisible();

  // An order keeps the colour.
  const beige = saved.variants.find((v: { option: string }) => v.option === "Бежевая");
  const order = await api("POST", "/orders", null, {
    contact_name: "Анна",
    contact_phone: "+7 700 123 45 67",
    delivery_city: "Алматы",
    delivery_address: "ул. Абая, 1",
    items: [{ variant_id: beige.id, quantity: 1 }],
  });
  await page.goto(`/admin/orders/${order.id}`);
  await expect(page.getByRole("cell", { name: "Бежевая", exact: true })).toBeVisible();
});
