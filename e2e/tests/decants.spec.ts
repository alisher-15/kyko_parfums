import { adminToken, api, createProduct, expect, test } from "./support";

test("распивы: скрыты на витрине, пока их не включили в настройках", async ({ page }) => {
  const admin = await adminToken();
  const { product } = await createProduct(admin, [
    { volume_ml: 100, stock: 5, retail_price: 50000 },
    { volume_ml: 10, stock: 20, retail_price: 7000, is_decant: true },
  ]);
  const settings = () => api("GET", "/admin/settings/pricing", admin);
  const setShown = async (on: boolean) =>
    api("PUT", "/admin/settings/pricing", admin, { ...(await settings()), show_decants: on });

  try {
    await setShown(false);
    await page.goto(`/products/${product.id}`);
    await expect(page.getByRole("button", { name: /^100 мл/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Распив/ })).toHaveCount(0);

    await setShown(true);
    await page.reload();
    await page.getByRole("button", { name: /^Распив/ }).click();
    await expect(page.getByRole("button", { name: /^10 мл/ })).toBeVisible();
    await expect(page.getByText("Распив — тот же аромат")).toBeVisible();
    await page.getByRole("button", { name: "В корзину" }).first().click();
    await page.goto("/cart");
    await expect(page.getByText("10 мл, распив")).toBeVisible();
  } finally {
    await setShown(false);
  }
});
