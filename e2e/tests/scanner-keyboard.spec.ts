import type { Page } from "@playwright/test";
import { randomEan } from "./barcodes";
import { adminToken, api, ensureStock, expect, loginAsAdmin, product, test, volume } from "./support";

/**
 * A hardware scanner: the whole code, then Enter, faster than any person types. The keys are made
 * in the page in one go, so the gaps between them are well under the hook's limits
 * (use-scanner-capture.ts) however slow the machine running the test is; driving the real
 * keyboard through Playwright puts a round trip between keys, which on a busy CI can exceed
 * them. What the browser does with a real key is done here too: a character not prevented by a
 * handler goes into the focused text field (the hook must put the field back).
 * `russianLayout`: physical keys A/B/C arrive as Ф/И/С, as with the Russian layout switched on.
 */
function scanner(page: Page, code: string, { russianLayout = false } = {}) {
  return page.evaluate(
    ({ code, russianLayout }) => {
      const ru: Record<string, string> = { A: "Ф", B: "И", C: "С" };
      const press = (key: string, keyCode: string, shiftKey = false) => {
        const el = document.activeElement || document.body;
        const typed = el.dispatchEvent(
          new KeyboardEvent("keydown", { key, code: keyCode, shiftKey, bubbles: true, cancelable: true }),
        );
        if (typed && key.length === 1 && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, el.value + key);
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: key, inputType: "insertText" }));
        }
        el.dispatchEvent(new KeyboardEvent("keyup", { key, code: keyCode, shiftKey, bubbles: true, cancelable: true }));
      };
      for (const ch of code) {
        if (/[A-Z]/.test(ch)) press(russianLayout ? ru[ch] : ch, `Key${ch}`, true);
        else press(ch, `Digit${ch}`);
      }
      press("Enter", "Enter");
    },
    { code, russianLayout },
  );
}

test("ручной сканер: срабатывает где бы ни стоял курсор и в русской раскладке", async ({ page }) => {
  const admin = await adminToken();
  const coco = await product(admin, "coco");
  const sauvage = await product(admin, "sauvage");
  const coco50 = volume(coco, 50);
  const coco100 = volume(coco, 100);
  const sauvage100 = volume(sauvage, 100);
  await ensureStock(admin, coco50, 3);
  await ensureStock(admin, sauvage100, 3);
  const ean = randomEan();
  // A code of the line already in the receipt: a scan the test waits for (see below).
  const marker = randomEan();
  const alnum = `ABC${Math.floor(10000 + Math.random() * 89999)}`;
  await api("POST", `/admin/variants/${coco50.id}/barcodes`, admin, { code: ean });
  await api("POST", `/admin/variants/${sauvage100.id}/barcodes`, admin, { code: alnum });
  await api("POST", `/admin/variants/${coco100.id}/barcodes`, admin, { code: marker });
  const receipt = await api("POST", "/admin/receipts", admin, {});
  await api("POST", `/admin/receipts/${receipt.id}/lines`, admin, { variant_id: coco100.id, quantity: 1 });
  const lines = async (): Promise<Record<number, number>> =>
    Object.fromEntries(
      (await api("GET", `/admin/receipts/${receipt.id}`, admin)).items.map((i: { variant_id: number; quantity: number }) => [
        i.variant_id,
        i.quantity,
      ]),
    );

  await loginAsAdmin(page);
  await page.goto(`/admin/receipts/${receipt.id}`);
  const scanField = page.getByPlaceholder("Отсканируйте штрихкод");
  await expect(scanField).toBeVisible();

  await test.step("курсор в поле количества другой строки", async () => {
    const qty100 = page.locator("li", { hasText: "Coco Mademoiselle, 100 мл" }).locator("input").first();
    await qty100.click();
    await scanner(page, ean);
    await expect(page.getByRole("status").getByText("Chanel Coco Mademoiselle, 50 мл")).toBeVisible();
    await expect.poll(async () => (await lines())[coco50.id]).toBe(1);
    expect((await lines())[coco100.id], "the field the scan landed in is unchanged").toBe(1);
    await expect(qty100).toHaveValue("1");
    await expect(scanField).toBeFocused();
  });

  await test.step("человек медленно печатает цифры в поле поставщика — это не скан", async () => {
    await page.getByLabel("Поставщик", { exact: true }).selectOption({ label: "Другой…" });
    const supplier = page.getByLabel("Другой поставщик");
    await supplier.click();
    // The real keyboard: Playwright waits the delay between keys, so they are never closer.
    await page.keyboard.type(ean, { delay: 90 });
    await page.keyboard.press("Enter");
    // Scans are handled one by one, in order: once a scan made after the typing is in the
    // receipt, a scan the typing might have made would be in it too.
    await scanner(page, marker);
    await expect.poll(async () => (await lines())[coco100.id]).toBe(2);
    expect((await lines())[coco50.id]).toBe(1);
    await expect(supplier).toHaveValue(ean);
    await supplier.fill("");
  });

  await test.step("курсор нигде", async () => {
    await page.getByRole("heading", { name: /Приёмка/ }).click();
    await scanner(page, ean);
    await expect.poll(async () => (await lines())[coco50.id]).toBe(2);
  });

  await test.step("русская раскладка: ФИС… читается как ABC…", async () => {
    await page.getByRole("heading", { name: /Приёмка/ }).click();
    await scanner(page, alnum, { russianLayout: true });
    await expect(page.getByRole("status").getByText("Dior Sauvage, 100 мл")).toBeVisible();
    await expect.poll(async () => (await lines())[sauvage100.id]).toBe(1);

    const russian = alnum.replace("A", "Ф").replace("B", "И").replace("C", "С");
    await scanField.fill(russian);
    await scanField.press("Enter");
    await expect.poll(async () => (await lines())[sauvage100.id]).toBe(2);
  });

  await test.step("касса: курсор в имени покупателя", async () => {
    await page.goto("/admin/pos");
    const name = page.getByLabel("Имя покупателя (необязательно)");
    await name.click();
    await scanner(page, ean);
    await expect(page.getByText("В чеке, шт.")).toBeVisible();
    await expect(name).toHaveValue("");
    await expect(page.locator("li", { hasText: "Coco Mademoiselle, 50 мл" }).first()).toBeVisible();
    await name.click();
    await scanner(page, alnum, { russianLayout: true });
    await expect(page.locator("li", { hasText: "Sauvage, 100 мл" }).first()).toBeVisible();
  });
});
