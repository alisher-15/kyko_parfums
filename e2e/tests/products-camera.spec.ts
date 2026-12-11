import { CAMERA_CODES } from "./barcodes";
import { adminToken, api, ensureStock, expect, loginAsAdmin, product, test, volume } from "./support";

// «Товары» in the admin panel: «Камера» beside the search reads a barcode; the summary of the
// volume that carries it opens (cost, prices, stock), and «Открыть карточку» leads on to the
// product; none is said on the camera screen. The browser of this project has a fake webcam
// that shows CAMERA_CODES in turn (global-setup.ts).
const [codeA, codeB] = CAMERA_CODES;

/** Product id by the camera code its volume carries: whichever code is read first. */
const owners = new Map<string, number>();
/** The volume's id and label by the same code. */
const volumes = new Map<string, { id: number; label: string }>();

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
  volumes.set(codeA, { id: coco50.id, label: "50 мл" });
  volumes.set(codeB, { id: sauvage100.id, label: "100 мл" });
});

test("товары: «Камера» открывает сводку по объёму, из неё — карточку, «Назад» — список без фильтра", async ({
  page,
}) => {
  const admin = await adminToken();
  for (const [code, id] of owners) {
    const found = await api("GET", `/admin/barcodes/${code}`, admin);
    expect(found.product_id, `product with ${code}`).toBe(id);
    expect(found.variant_id, `volume with ${code}`).toBe(volumes.get(code)!.id);
  }
  const ids = [...owners.values()].join("|");

  await loginAsAdmin(page);
  await page.goto("/admin/products");
  const search = page.getByRole("searchbox", { name: "Поиск товара" });
  await expect(search).toHaveValue("");
  await page.getByRole("button", { name: "Камера" }).click();
  await page.waitForURL(
    (url) => url.pathname === "/admin/products/summary" && new RegExp(`^(${ids})$`).test(url.searchParams.get("product") ?? ""),
    { timeout: 30_000 },
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The summary of the volume the code was read from.
  const url = new URL(page.url());
  const code = [...owners].find(([, id]) => String(id) === url.searchParams.get("product"))![0];
  const scanned = volumes.get(code)!;
  expect(url.searchParams.get("variant")).toBe(String(scanned.id));
  await expect(page.getByTestId("summary-volume")).toHaveText(scanned.label);
  const prices = page.getByRole("region", { name: "Цены" });
  for (const label of ["Себестоимость", "Розница", "Опт", "Крупный опт"]) {
    await expect(prices.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Наличие" }).getByText("Остаток")).toBeVisible();
  await expect(page.getByRole("region", { name: "Коды" }).getByText(code)).toBeVisible();

  await page.getByRole("link", { name: "Открыть карточку" }).click();
  await page.waitForURL(new RegExp(`/admin/products/(${ids})$`));

  await page.goBack();
  await page.waitForURL((u) => u.pathname === "/admin/products/summary");
  await page.goBack();
  await page.waitForURL((u) => u.pathname === "/admin/products");
  expect(new URL(page.url()).searchParams.get("q") ?? "", "the list is not filtered by the code").toBe("");
  await expect(search).toHaveValue("");
  await expect(page.locator("a[href^='/admin/products/']").first()).toBeVisible();
});

test("товары: «Камера» и штрихкод без товара — «Товар не найден»", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto("/admin/products");
  // Whatever the camera reads, no volume and no product has it.
  await page.route(
    (url) => url.pathname.startsWith("/api/admin/barcodes/"),
    (route) => route.fulfill({ status: 404, json: { detail: "Штрихкод не найден" } }),
  );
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
