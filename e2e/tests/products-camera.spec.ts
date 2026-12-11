import { CAMERA_CODES } from "./barcodes";
import { adminToken, api, ensureStock, expect, loginAsAdmin, product, test, volume } from "./support";

// «Товары» in the admin panel: «Камера» beside the search reads a barcode; the one product that
// has it opens, none is said on the camera screen. The browser of this project has a fake webcam
// that shows CAMERA_CODES in turn (global-setup.ts).
const [codeA, codeB] = CAMERA_CODES;

/** Product id by the camera code its volume carries: whichever code is read first. */
const owners = new Map<string, number>();

test.beforeAll(async () => {
  const admin = await adminToken();
  const coco = await product(admin, "coco");
  const sauvage = await product(admin, "sauvage");
  const coco50 = volume(coco, 50);
  const sauvage100 = volume(sauvage, 100);
  await ensureStock(admin, coco50, 5);
  await ensureStock(admin, sauvage100, 5);
  // Idempotent, as in scanner-camera.spec.ts: the same code on the same volume is fine again.
  await api("POST", `/admin/variants/${coco50.id}/barcodes`, admin, { code: codeA });
  await api("POST", `/admin/variants/${sauvage100.id}/barcodes`, admin, { code: codeB });
  owners.set(codeA, coco.id);
  owners.set(codeB, sauvage.id);
});

test("товары: «Камера» открывает единственный товар со штрихкодом, «Назад» — список без фильтра", async ({
  page,
}) => {
  const admin = await adminToken();
  for (const [code, id] of owners) {
    const found = await api("GET", `/admin/products?q=${code}`, admin);
    expect(found.items.map((p: { id: number }) => p.id), `products with ${code}`).toEqual([id]);
  }
  const ids = [...owners.values()].join("|");

  await loginAsAdmin(page);
  await page.goto("/admin/products");
  const search = page.getByRole("searchbox", { name: "Поиск товара" });
  await expect(search).toHaveValue("");
  await page.getByRole("button", { name: "Камера" }).click();
  await page.waitForURL(new RegExp(`/admin/products/(${ids})$`), { timeout: 30_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goBack();
  await page.waitForURL((url) => url.pathname === "/admin/products");
  expect(new URL(page.url()).searchParams.get("q") ?? "", "the list is not filtered by the code").toBe("");
  await expect(search).toHaveValue("");
  await expect(page.locator("a[href^='/admin/products/']").first()).toBeVisible();
});

test("товары: «Камера» и штрихкод без товара — «Товар не найден»", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/products");
  // Whatever the camera reads, no product has it.
  await page.route(
    (url) => url.pathname === "/api/admin/products" && !!url.searchParams.get("q"),
    (route) => route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 2 } }),
  );
  await page.getByRole("button", { name: "Камера" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Товар не найден")).toBeVisible({ timeout: 25_000 });
  // The camera screen stays open for the next try, and the list stays where it was.
  expect(new URL(page.url()).pathname).toBe("/admin/products");
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Поиск товара" })).toHaveValue("");
});
