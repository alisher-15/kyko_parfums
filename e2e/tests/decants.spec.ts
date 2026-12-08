import { adminToken, api, createProduct, expect, test } from "./support";

const photo = "/og.png";

test("распивы: скрыты, пока их не включили; галерея 3/5/10 мл + флакон, точки следуют за размером", async ({
  page,
}) => {
  const admin = await adminToken();
  const { product } = await createProduct(admin, [
    { volume_ml: 100, stock: 5, retail_price: 50000, photo_url: photo },
    { volume_ml: 3, stock: 20, retail_price: 4000, is_decant: true, photo_url: photo },
    { volume_ml: 5, stock: 20, retail_price: 5500, is_decant: true, photo_url: photo },
    { volume_ml: 10, stock: 20, retail_price: 7000, is_decant: true, photo_url: photo },
  ]);
  const settings = () => api("GET", "/admin/settings/pricing", admin);
  const setShown = async (on: boolean) =>
    api("PUT", "/admin/settings/pricing", admin, { ...(await settings()), show_decants: on });
  const dots = page.getByRole("tab");
  const selected = async () =>
    (await dots.evaluateAll((els) => els.map((e) => e.getAttribute("aria-selected")))).indexOf("true");

  try {
    // Hidden: only the bottle, one photo, no gallery.
    await setShown(false);
    await page.goto(`/products/${product.id}`);
    await expect(page.getByRole("button", { name: /^100 мл/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Распив/ })).toHaveCount(0);
    await expect(page.getByTestId("gallery")).toHaveCount(0);

    // Shown: four photos, the bottle's last; the bottle is selected, so is the last dot.
    await setShown(true);
    await page.reload();
    await expect(dots).toHaveCount(4);
    await expect.poll(selected).toBe(3);

    // A size moves the gallery and the dot.
    await page.getByRole("button", { name: /^Распив/ }).click();
    await page.getByRole("button", { name: /^5 мл/ }).click();
    await expect.poll(selected).toBe(1);
    await page.getByRole("button", { name: /^10 мл/ }).click();
    await expect.poll(selected).toBe(2);
    await page.getByRole("button", { name: /^3 мл/ }).click();
    await expect.poll(selected).toBe(0);

    // Swiping moves the dot only: the selected size stays.
    await page.getByRole("button", { name: /^5 мл/ }).click();
    await expect.poll(selected).toBe(1);
    await page.getByTestId("gallery").evaluate((el) => el.scrollTo({ left: 0 }));
    await expect.poll(selected).toBe(0);
    await expect(page.getByRole("button", { name: /^5 мл/ })).toHaveAttribute("aria-pressed", "true");

    // The bottle goes to the last photo.
    await page.getByRole("button", { name: /^Товар/ }).click();
    await expect.poll(selected).toBe(3);

    // A decant in the cart carries its name.
    await page.getByRole("button", { name: /^Распив/ }).click();
    await page.getByRole("button", { name: "В корзину" }).first().click();
    await page.goto("/cart");
    await expect(page.getByText(/мл, распив/)).toBeVisible();
  } finally {
    await setShown(false);
  }
});
