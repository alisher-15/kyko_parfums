import type { Locator } from "@playwright/test";
import { adminToken, api, call, createProduct, expect, loginAsAdmin, newCustomer, test, type Json } from "./support";

// «Главная страница» in the admin: the owner orders, hides and renames the home page's blocks.
// Tests share one database, so every test leaves the home page as it was (the reset).

const HITS = /^(Хиты продаж|Популярное)$/;
const TESTERS_DEFAULT = "Тестеры — тот же аромат дешевле";

test("главная: владелец прячет «Хиты продаж», переименовывает «Тестеры» и возвращает как было", async ({
  page,
  openPage,
}) => {
  const admin = await adminToken();
  // A tester of its own, so the testers block has something to show whatever earlier tests sold.
  const { product } = await createProduct(admin, [
    { volume_ml: 50, stock: 5, retail_price: 30000 },
    { volume_ml: 50, stock: 5, retail_price: 25000, is_tester: true },
  ]);
  const renamed = `Тестеры недели ${Date.now()}`;
  await api("POST", "/admin/home-blocks/reset", admin);
  try {
    const guest = await openPage();
    await test.step("по умолчанию: хиты и тестеры со своими заголовками", async () => {
      await guest.goto("/");
      await expect(guest.getByRole("heading", { level: 2, name: HITS })).toBeVisible();
      await expect(guest.getByRole("heading", { level: 2, name: TESTERS_DEFAULT })).toBeVisible();
    });

    await test.step("админка: скрыть хиты, свой заголовок у тестеров, сохранить", async () => {
      await loginAsAdmin(page);
      await page.goto("/admin/home");
      await expect(page.getByRole("heading", { level: 1, name: "Главная страница" })).toBeVisible();
      const hits = page.getByRole("group", { name: "Хиты продаж", exact: true });
      // The admin names a block by its default heading (the server's default_title).
      const testers = page.getByRole("group", { name: TESTERS_DEFAULT, exact: true });
      // The banners and the trust row have no heading to change.
      await expect(page.getByRole("group", { name: "Баннеры акций", exact: true }).getByLabel("Заголовок", { exact: true })).toBeDisabled();
      await hits.getByLabel("Показывать").uncheck();
      await testers.getByLabel("Заголовок", { exact: true }).fill(renamed);
      await page.getByRole("button", { name: "Сохранить", exact: true }).click();
      await expect(page.getByText(/^Сохранено/)).toBeVisible();

      const shown: Json = await api("GET", "/home");
      const keys = shown.blocks.map((b: Json) => b.key);
      expect(keys).not.toContain("hits");
      expect(shown.blocks.find((b: Json) => b.key === "testers")).toMatchObject({ title: renamed });
    });

    await test.step("гость: хитов нет, у тестеров новый заголовок", async () => {
      await guest.goto("/");
      await expect(guest.getByRole("heading", { level: 2, name: renamed })).toBeVisible();
      await expect(guest.getByRole("heading", { level: 2, name: "С чего начнём?" })).toBeVisible();
      await expect(guest.getByRole("heading", { level: 2, name: HITS })).toHaveCount(0);
      await expect(guest.getByRole("heading", { level: 2, name: TESTERS_DEFAULT })).toHaveCount(0);
    });

    await test.step("«Вернуть как было»: всё снова по умолчанию", async () => {
      page.once("dialog", (d) => d.accept());
      await page.getByRole("button", { name: "Вернуть как было" }).click();
      await expect(page.getByText("Главная страница — как было.")).toBeVisible();
      await expect(page.getByRole("group", { name: "Хиты продаж", exact: true }).getByLabel("Показывать")).toBeChecked();
      await expect(page.getByRole("group", { name: TESTERS_DEFAULT, exact: true }).getByLabel("Заголовок", { exact: true })).toHaveValue("");

      await guest.goto("/");
      await expect(guest.getByRole("heading", { level: 2, name: HITS })).toBeVisible();
      await expect(guest.getByRole("heading", { level: 2, name: TESTERS_DEFAULT })).toBeVisible();
    });
  } finally {
    await api("POST", "/admin/home-blocks/reset", admin).catch(() => {});
    // A product with stock is refused (it is hidden instead, as the admin panel says).
    await api("DELETE", `/admin/products/${product.id}`, admin)
      .catch(() => api("PATCH", `/admin/products/${product.id}`, admin, { is_active: false }))
      .catch(() => {});
  }
});

test("главная: порядок блоков из админки, а «Главная страница» — только владельцу", async ({ page }) => {
  const admin = await adminToken();
  await api("POST", "/admin/home-blocks/reset", admin);
  try {
    // «Бренды» to the top through the API, as the page's «Сохранить» sends it.
    const rows: Json[] = await api("GET", "/admin/home-blocks", admin);
    const brands = rows.find((r) => r.key === "brands");
    const order = [brands, ...rows.filter((r) => r.key !== "brands")];
    const fields = ({ key, hidden, title, subtitle, starts_on, ends_on, audience }: Json) => ({
      key,
      hidden,
      title,
      subtitle,
      starts_on,
      ends_on,
      audience,
    });
    await api("PUT", "/admin/home-blocks", admin, { blocks: order.map(fields) });

    await page.goto("/");
    const brandsRow = page.getByRole("navigation", { name: "Бренды" });
    const start = page.getByRole("heading", { level: 2, name: "С чего начнём?" });
    await expect(brandsRow).toBeVisible();
    await expect(start).toBeVisible();
    // The page opens in the default order and moves the blocks into the owner's when /home
    // answers, so wait for that rather than measure the first frame.
    const top = async (l: Locator) => (await l.boundingBox())!.y;
    await expect.poll(async () => (await top(brandsRow)) < (await top(start))).toBe(true);

    // The admin page: in the owner's order, with the arrows.
    await loginAsAdmin(page);
    await page.goto("/admin/home");
    // The first row: nothing above it.
    await expect(page.getByRole("button", { name: "Бренды: выше" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Баннеры акций: выше" })).toBeEnabled();

    // Staff who are not the owner get no answer from the API.
    const cashier = await newCustomer("home-cashier", "cashier");
    expect((await call("GET", "/admin/home-blocks", cashier.token)).status).toBe(403);
  } finally {
    await api("POST", "/admin/home-blocks/reset", admin).catch(() => {});
  }
});
