import type { Page } from "@playwright/test";
import { addDecants, adminToken, demoProduct, expect, note, openApp, shot, showDecants, test } from "./kit";

// Change 3: decants in the catalog as testers are: the «Распивы» filter, the tile in «С чего
// начнём?», the home block «Распивы — попробовать аромат», the «Распив» badge and the
// «распив 3 / 5 / 10 мл» line on cards. Site (computer and phone) and the app.

const BLOCK = "Распивы — попробовать аромат";

async function siteHome(page: Page, prefix: string) {
  await page.goto("/");
  const start = page.getByRole("navigation", { name: "С чего начнём" });
  await start.scrollIntoViewIfNeeded();
  await expect(start.locator('a[href="/catalog?decant=true"]')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await shot(page, `${prefix}-home-start-tiles`);
  const tile = start.locator('a[href="/catalog?decant=true"]');
  note(`${prefix}: плитка «Распивы»: «${(await tile.innerText()).replace(/\s+/g, " ")}»; плиток всего ${await start.locator("a").count()}`);

  const rows = await start.locator("a").evaluateAll((els) => {
    const ys = els.map((e) => Math.round(e.getBoundingClientRect().top));
    const by: Record<number, number> = {};
    ys.forEach((y) => (by[y] = (by[y] ?? 0) + 1));
    return Object.values(by);
  });
  note(`${prefix}: плитки по рядам: ${JSON.stringify(rows)}`);

  const block = page.getByText(BLOCK);
  await expect.soft(block, "home block «Распивы — попробовать аромат»").toBeVisible();
  if (await block.count()) {
    await block.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -80));
    await page.waitForTimeout(500);
    await shot(page, `${prefix}-home-decants-block`);
    const section = page.locator("section", { has: block }).last();
    const badges = await section.getByText("Распив", { exact: true }).count();
    const lines = await section.getByText(/распив 3 \/ 5 \/ 10 мл/).count();
    const first = await section.locator("a[href^='/products/']").first().innerText().catch(() => "");
    note(`${prefix}: первая карточка блока: «${first.replace(/\s+/g, " ")}»`);
    note(`${prefix}: в блоке «Распивы» значков «Распив»: ${badges}, строк «распив 3 / 5 / 10 мл»: ${lines}`);
    expect.soft(badges).toBeGreaterThan(0);
    expect.soft(lines).toBeGreaterThan(0);
  }
  return tile;
}

test("3. Распивы в каталоге, на главной и на карточках (сайт и приложение)", async ({ page, newPage }) => {
  test.setTimeout(300_000);
  const admin = await adminToken();
  await showDecants(admin, true);
  const coco = await demoProduct(admin, "coco");
  const sauvage = await demoProduct(admin, "sauvage");
  await addDecants(admin, coco.id);
  await addDecants(admin, sauvage.id);
  note(`распивы 3/5/10 мл добавлены демо-товарам: ${coco.brand.name} ${coco.name}, ${sauvage.brand.name} ${sauvage.name}`);

  await test.step("сайт, компьютер: главная, плитка, блок, фильтр каталога", async () => {
    const tile = await siteHome(page, "c3-01-site-desktop");
    await tile.click();
    await page.waitForURL(/\/catalog\?decant=true/);
    await page.waitForLoadState("networkidle");
    await shot(page, "c3-02-site-desktop-catalog-decant-filter");
    await expect.soft(page.getByRole("heading", { name: "Распивы" }).first()).toBeVisible();
    const filter = page.getByRole("checkbox", { name: "Распивы" });
    if (await filter.count()) expect.soft(await filter.first().isChecked(), "the «Распивы» filter is ticked").toBe(true);
    const cards = await page.locator("a[href^='/products/']").evaluateAll((els) => new Set(els.map((e) => e.getAttribute("href"))).size);
    const badges = await page.getByText("Распив", { exact: true }).count();
    const lines = await page.getByText(/распив 3 \/ 5 \/ 10 мл/).count();
    note(`сайт /catalog?decant=true: товаров ${cards}, значков «Распив» ${badges}, строк «распив …» ${lines}`);
    expect.soft(cards).toBeGreaterThanOrEqual(2);
    expect.soft(badges).toBeGreaterThanOrEqual(2);
    // The plain catalog: the same products without the decant badge (the bottle's price).
    await page.goto("/catalog?q=coco");
    await page.waitForLoadState("networkidle");
    await shot(page, "c3-03-site-desktop-plain-catalog-coco");
  });

  await test.step("сайт: распивы выключены — плитки и блока нет", async () => {
    await showDecants(admin, false);
    await page.goto("/");
    await page.getByRole("navigation", { name: "С чего начнём" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await shot(page, "c3-04-site-desktop-home-decants-off");
    const tiles = await page.locator('a[href="/catalog?decant=true"]').count();
    const block = await page.getByText(BLOCK).count();
    note(`распивы выключены: плиток «Распивы» ${tiles}, блоков ${block}`);
    expect.soft(tiles).toBe(0);
    expect.soft(block).toBe(0);
    await showDecants(admin, true);
  });

  await test.step("сайт, телефон 390×844: главная, каталог «Распивы», фильтры", async () => {
    const m = await newPage({ phone: true });
    await siteHome(m, "c3-05-site-phone");
    await m.goto("/catalog?decant=true");
    await m.waitForLoadState("networkidle");
    await shot(m, "c3-06-site-phone-catalog-decant-filter");
    const filters = m.getByRole("button", { name: /Фильтры/ });
    if (await filters.count()) {
      await filters.first().click();
      await m.waitForTimeout(600);
      await shot(m, "c3-07-site-phone-filters-panel");
    }
  });

  await test.step("приложение: главная, плитка, блок, «Распивы», фильтры", async () => {
    const m = await newPage({ phone: true });
    await openApp(m, "/");
    const grid = m.getByTestId("start-grid");
    await expect(grid).toBeVisible({ timeout: 30_000 });
    await grid.scrollIntoViewIfNeeded();
    await m.waitForTimeout(1500);
    await shot(m, "c3-08-app-home-start-tiles");
    const tile = grid.getByRole("link", { name: "Распивы" });
    const appRows = await grid.getByRole("link").evaluateAll((els) => {
      const by: Record<number, string[]> = {};
      els.forEach((e) => {
        const y = Math.round(e.getBoundingClientRect().top);
        (by[y] ??= []).push(e.getAttribute("aria-label") ?? "");
      });
      return Object.values(by);
    });
    note(`приложение: плитки «С чего начнём?» по рядам: ${JSON.stringify(appRows)}`);
    await expect.soft(tile, "app tile «Распивы»").toBeVisible();
    const block = m.getByText(BLOCK);
    await expect.soft(block, "app home block").toBeVisible();
    if (await block.count()) {
      await block.scrollIntoViewIfNeeded();
      await m.waitForTimeout(800);
      await shot(m, "c3-09-app-home-decants-block");
      const badges = await m.getByText("Распив", { exact: true }).count();
      const lines = await m.getByText(/распив 3 \/ 5 \/ 10 мл/).count();
      note(`приложение, главная: значков «Распив» ${badges}, строк «распив 3 / 5 / 10 мл» ${lines}`);
      expect.soft(badges).toBeGreaterThan(0);
      expect.soft(lines).toBeGreaterThan(0);
    }
    if (await tile.count()) {
      await grid.scrollIntoViewIfNeeded();
      await tile.click();
      await m.waitForURL(/collection/, { timeout: 15_000 }).catch(() => {});
      await m.waitForTimeout(1500);
      await shot(m, "c3-10-app-collection-decants");
      note(`приложение, «Распивы»: адрес ${m.url()}; значков ${await m.getByText("Распив", { exact: true }).count()}, строк ${await m.getByText(/распив 3 \/ 5 \/ 10 мл/).count()}`);
    }

    await openApp(m, "/catalog");
    const open = m.getByText(/^Фильтры/).first();
    await open.click();
    await m.waitForTimeout(800);
    const toggle = m.getByLabel("Распивы");
    await expect.soft(toggle.first(), "app filter «Распивы»").toBeVisible();
    await toggle.first().scrollIntoViewIfNeeded().catch(() => {});
    await shot(m, "c3-11-app-filters-sheet");
    if (await toggle.count()) {
      await toggle.first().click();
      await m.waitForTimeout(300);
      await shot(m, "c3-12-app-filters-decants-on");
      await m.getByTestId("filters-apply").click();
      await m.waitForTimeout(1500);
      await shot(m, "c3-13-app-catalog-decants-filtered");
      note(`приложение, каталог с фильтром «Распивы»: значков ${await m.getByText("Распив", { exact: true }).count()}`);
    }
  });
});
