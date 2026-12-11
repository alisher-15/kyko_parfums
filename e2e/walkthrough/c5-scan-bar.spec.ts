import type { Page } from "@playwright/test";
import { DEMO_PASSWORD, ensureStock, placeOrder, product, tokenFor, volume } from "../tests/support";
import { PHONE, adminToken, adminTokens, api, expect, note, openApp, shot, test } from "./kit";

// Change 5: the app's staff screens (till, receipt, stock count, order picking) have a big
// «Сканировать» bar docked at the bottom (testID scan-camera) that opens the camera.

async function checkBar(m: Page, prefix: string, cameraTitle: RegExp) {
  const bar = m.getByTestId("scan-camera");
  await expect(bar.first()).toBeVisible({ timeout: 30_000 });
  const count = await bar.count();
  await shot(m, `${prefix}-a-top`);
  const where = async () => {
    const b = await bar.first().boundingBox();
    const tabs = await m.getByRole("tablist").first().boundingBox().catch(() => null);
    return { b, tabs };
  };
  const top = await where();
  // Scroll the screen's list to its end: the bar stays where it is.
  await m.mouse.move(PHONE.width / 2, PHONE.height / 3);
  for (let i = 0; i < 6; i++) await m.mouse.wheel(0, 800);
  await m.waitForTimeout(800);
  await shot(m, `${prefix}-b-scrolled`);
  const scrolled = await where();
  const b = scrolled.b;
  const tabs = scrolled.tabs;
  const text = await bar.first().innerText().catch(() => "");
  note(
    `${prefix}: кнопок scan-camera ${count}; текст «${text.trim()}»; кнопка ${JSON.stringify(b)}; ` +
      `панель вкладок ${JSON.stringify(tabs)}; до прокрутки кнопка была ${JSON.stringify(top.b)}`,
  );
  expect.soft(count, "one scan button (no second camera button beside the field)").toBe(1);
  expect.soft(text.toLowerCase()).toContain("сканировать");
  if (b) {
    expect.soft(b.height, "a big bar").toBeGreaterThanOrEqual(48);
    expect.soft(b.y + b.height, "inside the screen").toBeLessThanOrEqual(PHONE.height);
    if (tabs) expect.soft(b.y + b.height, "above the tab bar, not behind it").toBeLessThanOrEqual(tabs.y + 1);
    if (top.b) expect.soft(Math.round(b.y), "docked: it does not move with the list").toBe(Math.round(top.b.y));
  }
  await bar.first().click();
  await expect.soft(m.getByTestId("scan-close").last(), "the camera screen opens").toBeVisible({ timeout: 15_000 });
  await expect.soft(m.getByText(cameraTitle).last(), "the camera screen has its title").toBeVisible();
  await m.waitForTimeout(4000);
  await shot(m, `${prefix}-c-camera`);
  const camera = (await m.locator("body").innerText()).replace(/\s+/g, " ").slice(-300);
  note(`${prefix}: экран камеры (конец текста): «${camera}»; video элементов ${await m.locator("video").count()}`);
  const close = m.getByTestId("scan-close");
  if (await close.count()) await close.last().click();
  await m.waitForTimeout(600);
}

test("5. Кнопка «Сканировать» внизу экранов сотрудника (приложение)", async ({ newPage }) => {
  test.setTimeout(300_000);
  const admin = await adminToken();
  const tokens = await adminTokens();

  await test.step("касса", async () => {
    const m = await newPage({ phone: true, tokens, camera: true });
    await openApp(m, "/admin/pos");
    await checkBar(m, "c5-01-app-pos", /Продажа в магазине/);
  });

  await test.step("приёмка", async () => {
    const receipt = await api("POST", "/admin/receipts", admin, { supplier: "Обход PR 155" });
    const m = await newPage({ phone: true, tokens, camera: true });
    await openApp(m, `/admin/receipts/${receipt.id}`);
    await checkBar(m, "c5-02-app-receipt", new RegExp(`Приёмка № ${receipt.id}`));
  });

  await test.step("пересчёт", async () => {
    const count = await api("POST", "/admin/counts", admin, { note: "Обход PR 155" });
    const m = await newPage({ phone: true, tokens, camera: true });
    await openApp(m, `/admin/counts/${count.id}`);
    await checkBar(m, "c5-03-app-count", new RegExp(`Инвентаризация № ${count.id}`));
  });

  await test.step("сборка заказа", async () => {
    const coco = volume(await product(admin, "coco"), 50);
    const sauvage = volume(await product(admin, "sauvage"), 100);
    await ensureStock(admin, coco, 5);
    await ensureStock(admin, sauvage, 5);
    const retail = await tokenFor("retail@example.com", DEMO_PASSWORD);
    const order = await placeOrder(retail, [
      { variant_id: coco.id, quantity: 1 },
      { variant_id: sauvage.id, quantity: 2 },
    ]);
    const m = await newPage({ phone: true, tokens, camera: true });
    await openApp(m, `/admin/orders/${order.id}`);
    await expect(m.getByText("Собрать заказ").first()).toBeVisible({ timeout: 30_000 });
    await shot(m, "c5-04-app-order-before-picking");
    note(`заказ до «Собрать заказ»: кнопок scan-camera ${await m.getByTestId("scan-camera").count()}`);
    await m.getByText("Собрать заказ").first().click();
    await m.waitForTimeout(800);
    await checkBar(m, "c5-05-app-order-picking", new RegExp(`Сборка заказа № ${order.id}`));
  });
});
