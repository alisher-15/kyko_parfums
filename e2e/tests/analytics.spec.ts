import { adminToken, expect, loginAsAdmin, product, test } from "./support";

test("аналитика: что смотрят и что искали, но не нашли", async ({ page, openPage }) => {
  const coco = await product(await adminToken(), "coco");
  const nonsense = `несуществующий аромат ${Date.now()}`;

  // A shopper opens a product and searches for something the shop doesn't have.
  const shopper = await openPage();
  await shopper.goto(`/products/${coco.id}`);
  await expect(shopper.getByRole("heading", { level: 1 })).toBeVisible();
  await shopper.goto(`/catalog?q=${encodeURIComponent(nonsense)}`);
  await expect(shopper.getByText(/ничего не найдено|ничего нет/i).first()).toBeVisible();
  // The events go out in a batch every few seconds.
  await shopper.waitForTimeout(5_000);

  // The owner sees both in «Аналитика»; the admin's own browsing is left out.
  await loginAsAdmin(page);
  await page.goto("/admin/analytics");
  await expect(page.getByRole("heading", { name: "Аналитика" })).toBeVisible();
  await page.getByRole("button", { name: "7 дней" }).click();
  const notFound = page.locator("section").filter({ hasText: "Искали, но не нашли" });
  await expect(notFound.getByRole("link", { name: nonsense })).toBeVisible();
  const viewed = page.locator("section").filter({ hasText: "Что смотрят" });
  await expect(viewed.getByRole("link", { name: new RegExp(coco.name) })).toBeVisible();
});
