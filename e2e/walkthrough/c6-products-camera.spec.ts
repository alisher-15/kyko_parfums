import { CAMERA_CODES } from "../tests/barcodes";
import { loginAsAdmin } from "../tests/support";
import { adminToken, adminTokens, api, demoProduct, expect, note, openApp, shot, test } from "./kit";

// Change 6: «Товары» search by camera: app (testID products-scan) and site («Камера»). A barcode
// of exactly one product opens it; an unknown one is said on the camera screen.
// The fake camera shows CAMERA_CODES[0] and [1] in turn, 3 s each.

const [codeA, codeB] = CAMERA_CODES;

test("6. Поиск товара камерой в «Товарах» (сайт и приложение)", async ({ page, newPage }) => {
  test.setTimeout(300_000);
  const admin = await adminToken();
  const tokens = await adminTokens();
  for (const code of [codeA, codeB]) {
    const found = await api("GET", `/admin/products?q=${code}`, admin);
    note(`до привязки: товаров со штрихкодом ${code}: ${found.total}`);
  }

  await test.step("сайт: неизвестный штрихкод", async () => {
    await loginAsAdmin(page);
    await page.goto("/admin/products");
    await expect(page.getByRole("button", { name: "Камера" })).toBeVisible();
    await shot(page, "c6-01-site-products-camera-button");
    await page.getByRole("button", { name: "Камера" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect.soft(dialog.getByText("Товар не найден"), "unknown code is said on the camera screen").toBeVisible({ timeout: 25_000 });
    await shot(page, "c6-02-site-camera-unknown-code");
    note(`сайт, неизвестный код: «${(await dialog.innerText()).replace(/\s+/g, " ").slice(0, 300)}»`);
    await dialog.getByRole("button", { name: "Закрыть" }).click();
  });

  let m = await newPage({ phone: true, tokens, camera: true });
  await test.step("приложение: кнопка у поиска и неизвестный штрихкод", async () => {
    await openApp(m, "/admin/products");
    const scan = m.getByTestId("products-scan");
    await expect(scan).toBeVisible({ timeout: 30_000 });
    await shot(m, "c6-03-app-products-scan-button");
    const s = await scan.boundingBox();
    const field = await m.getByTestId("products-search").boundingBox().catch(() => null);
    note(`приложение: кнопка камеры ${JSON.stringify(s)}, поле поиска ${JSON.stringify(field)}`);
    await scan.click();
    await expect.soft(m.getByTestId("scan-close").last()).toBeVisible({ timeout: 15_000 });
    await expect.soft(m.getByText("Товар не найден").last(), "app: unknown code is said").toBeVisible({ timeout: 25_000 });
    await shot(m, "c6-04-app-camera-unknown-code");
    note(`приложение, неизвестный код: «${(await m.locator("body").innerText()).replace(/\s+/g, " ").slice(-250)}»`);
    await m.getByTestId("scan-close").last().click();
  });

  // The first code now belongs to one product's volume (Coco Mademoiselle 50 ml).
  const coco = await demoProduct(admin, "coco");
  const v50 = coco.variants.find((v: { volume_ml: number; is_tester: boolean; is_decant: boolean }) => v.volume_ml === 50 && !v.is_tester && !v.is_decant);
  await api("POST", `/admin/variants/${v50.id}/barcodes`, admin, { code: codeA });
  note(`штрихкод ${codeA} привязан к ${coco.brand.name} ${coco.name} 50 мл (товар ${coco.id})`);

  await test.step("сайт: штрихкод одного товара открывает его", async () => {
    await page.goto("/admin/products");
    await page.getByRole("button", { name: "Камера" }).click();
    await page.waitForURL(new RegExp(`/admin/products/${coco.id}$`), { timeout: 30_000 }).catch(() => {});
    await page.waitForLoadState("networkidle");
    await shot(page, "c6-05-site-camera-opened-product");
    note(`сайт после скана: ${page.url()}`);
    expect.soft(page.url()).toMatch(new RegExp(`/admin/products/${coco.id}$`));
  });

  await test.step("приложение: штрихкод одного товара открывает его", async () => {
    // Chromium drops touch emulation after a fake-camera session: a fresh phone.
    m = await newPage({ phone: true, tokens, camera: true });
    await openApp(m, "/admin/products");
    await m.getByTestId("products-scan").click();
    await m.waitForURL(new RegExp(`/admin/products/${coco.id}`), { timeout: 30_000 }).catch(() => {});
    await m.waitForTimeout(2000);
    await shot(m, "c6-06-app-camera-opened-product");
    note(`приложение после скана: ${m.url()}`);
    expect.soft(m.url()).toMatch(new RegExp(`/admin/products/${coco.id}`));
    await m.goBack().catch(() => {});
    await m.waitForTimeout(1500);
    await shot(m, "c6-07-app-products-after-back");
    note(`приложение, назад к списку: поле поиска = «${await m.getByTestId("products-search").last().inputValue().catch(() => "?")}»`);
  });
});
