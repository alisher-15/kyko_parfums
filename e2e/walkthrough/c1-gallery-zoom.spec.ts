import type { Page } from "@playwright/test";
import { adminToken, api, decantVolumes, expect, newBrand, note, openApp, shot, showDecants, test } from "./kit";

// Change 1: the decant picture is shown larger when a decant is selected (site ProductGallery +
// lib/gallery.ts DECANT_ZOOM; app product-gallery.tsx + ProductImage zoom).

/** The slide the gallery shows now (by its selected dot) and how large its picture is drawn. */
async function siteSlide(page: Page) {
  return page.evaluate(() => {
    const dots = [...document.querySelectorAll('[role="tab"]')];
    const index = dots.findIndex((d) => d.getAttribute("aria-selected") === "true");
    const slide = document.querySelector<HTMLElement>(`[data-slide="${index}"]`);
    const inner = slide?.firstElementChild as HTMLElement | null;
    if (!slide || !inner) return null;
    const s = slide.getBoundingClientRect();
    const i = inner.getBoundingClientRect();
    return {
      index,
      slideWidth: Math.round(s.width),
      pictureWidth: Math.round(i.width),
      ratio: Math.round((i.width / s.width) * 100) / 100,
      transform: getComputedStyle(inner).transform,
      padding: getComputedStyle(slide).paddingLeft,
      src: slide.querySelector("img")?.getAttribute("src") ?? null,
    };
  });
}

test("1. Картинка распива крупнее при выборе распива (сайт и приложение)", async ({ page, newPage }) => {
  test.setTimeout(240_000);
  const admin = await adminToken();
  await showDecants(admin, true);
  const brand = await newBrand(admin, "Maison Обход");
  const product = await api("POST", "/admin/products", admin, {
    brand_id: brand.id,
    name: "Ambre Nuit",
    image_url: "/bottles/chanel-coco-mademoiselle.jpg",
    is_active: true,
    variants: [{ volume_ml: 100, retail_price: 52000, stock: 5 }, ...decantVolumes("generic")],
  });
  const url = `/products/${product.id}`;

  await test.step("сайт, компьютер: флакон, затем распив 5 мл", async () => {
    await page.goto(url);
    await expect(page.getByTestId("gallery")).toBeVisible();
    await shot(page, "c1-01-site-desktop-bottle-selected");
    const bottle = await siteSlide(page);
    note(`сайт, флакон: слайд ${JSON.stringify(bottle)}`);

    await page.getByRole("button", { name: /^Распив/ }).click();
    await page.getByRole("button", { name: /^5 мл/ }).click();
    await page.waitForTimeout(800);
    await shot(page, "c1-02-site-desktop-decant-5ml-zoomed");
    const decant = await siteSlide(page);
    note(`сайт, распив 5 мл: слайд ${JSON.stringify(decant)}`);
    expect.soft(decant?.src ?? "", "the decant's own picture is shown").toContain("decants");
    expect.soft(decant?.ratio ?? 0, "decant picture drawn 1.2× the slide").toBeCloseTo(1.2, 1);
    expect.soft(decant?.padding, "a decant slide has no padding").toBe("0px");

    // For comparison: the same slide as it was before the change (padding, no zoom).
    await page.evaluate((i) => {
      const slide = document.querySelector<HTMLElement>(`[data-slide="${i}"]`);
      const inner = slide?.firstElementChild as HTMLElement | null;
      if (slide && inner) {
        inner.style.transform = "none";
        slide.style.padding = "1.5rem";
      }
    }, decant?.index ?? 1);
    await shot(page, "c1-03-site-desktop-decant-5ml-as-before-for-comparison");
    await page.reload();
  });

  await test.step("сайт, телефон 390×844: распив 3 мл и 10 мл", async () => {
    const m = await newPage({ phone: true });
    await m.goto(url);
    await m.getByRole("button", { name: /^Распив/ }).click();
    await m.getByRole("button", { name: /^3 мл/ }).click();
    await m.waitForTimeout(800);
    await shot(m, "c1-04-site-phone-decant-3ml");
    const three = await siteSlide(m);
    note(`сайт-телефон, распив 3 мл: ${JSON.stringify(three)}`);
    expect.soft(three?.ratio ?? 0).toBeCloseTo(1.2, 1);
    await m.getByRole("button", { name: /^10 мл/ }).click();
    await m.waitForTimeout(800);
    await shot(m, "c1-05-site-phone-decant-10ml");
  });

  await test.step("приложение (веб-сборка), телефон: флакон и распив 5 мл", async () => {
    const m = await newPage({ phone: true });
    await openApp(m, `/product/${product.id}`);
    await expect(m.getByText("Ambre Nuit").first()).toBeVisible({ timeout: 30_000 });
    await shot(m, "c1-06-app-bottle-selected");
    await m.getByRole("radio", { name: "Распив" }).click();
    const five = product.variants.find((v: { is_decant: boolean; volume_ml: number }) => v.is_decant && v.volume_ml === 5);
    await m.getByTestId(`volume-${five.id}`).click();
    await m.waitForTimeout(1200);
    await shot(m, "c1-07-app-decant-5ml-zoomed");
    const zoomed = await m.evaluate(
      () =>
        [...document.querySelectorAll<HTMLElement>("*")].filter((el) =>
          getComputedStyle(el).transform.startsWith("matrix(1.2,"),
        ).length,
    );
    note(`приложение: элементов с transform scale(1.2) на экране товара: ${zoomed}`);
    expect.soft(zoomed, "the app draws decant pictures 1.2× larger").toBeGreaterThan(0);
  });
});
