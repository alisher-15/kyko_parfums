import { loginAsAdmin } from "../tests/support";
import {
  DECANT_PRICES,
  SITE,
  adminToken,
  api,
  bottlePhoto,
  decantVolumes,
  drawnBottlePng,
  expect,
  newBrand,
  note,
  openApp,
  shot,
  showDecants,
  test,
  upload,
  waitFor,
  type Json,
} from "./kit";

// Change 2: a new perfume (or a new photo) gets decant pictures drawn with its own bottle
// (backend/app/services/decant_composite.py, a background task after POST/PATCH /admin/products).

const decantPhotos = async (admin: string, id: number) => {
  const p = await api("GET", `/admin/products/${id}`, admin);
  return (p.variants as Json[])
    .filter((v) => v.is_decant)
    .map((v) => ({ id: v.id as number, ml: v.volume_ml as number, photo: v.photo_url as string | null, active: v.is_active, price: v.retail_price }));
};

const drawn = (id: number) => (photos: { photo: string | null }[]) =>
  photos.length > 0 && photos.every((v) => (v.photo ?? "").includes(`/decants/${id}/auto-`));

test("2. Новый парфюм сразу получает картинки распивов со своим флаконом", async ({ page, newPage }) => {
  test.setTimeout(300_000);
  const admin = await adminToken();
  await showDecants(admin, true);

  // A real shop photo (Bleu de Chanel from frontend/public/bottles) and a drawn bottle, both
  // uploaded as the admin panel does (kind=product: a white 600×600 square).
  const real = await upload(admin, bottlePhoto("chanel-bleu-de-chanel.jpg"), "bottle.jpg", "image/jpeg");
  const fake = await upload(admin, drawnBottlePng(), "drawn-bottle.png", "image/png");
  note(`загружено: реальное фото → ${JSON.stringify(real)}; нарисованный флакон → ${JSON.stringify(fake)}`);

  let realId = 0;
  await test.step("карточка с реальным фото, распивы добавились сами (как в админке)", async () => {
    const brand = await newBrand(admin, "Bleu Обход");
    const p = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: "Bleu Intense",
      image_url: real.url,
      is_active: true,
      variants: [{ volume_ml: 100, retail_price: 68000, stock: 3 }],
    });
    realId = p.id;
    const first = await decantPhotos(admin, p.id);
    note(`сразу после создания: ${JSON.stringify(first)}`);
    const photos = await waitFor(async () => {
      const now = await decantPhotos(admin, p.id);
      return drawn(p.id)(now) ? now : null;
    }, 40_000);
    const last = photos ?? (await decantPhotos(admin, p.id));
    note(`через фоновую задачу: ${JSON.stringify(last)}`);
    expect.soft(last.map((v) => v.ml).sort((a, b) => a - b), "decants 3/5/10 were added").toEqual([3, 5, 10]);
    expect.soft(drawn(p.id)(last), "every decant photo is /decants/<id>/auto-…").toBe(true);
    // The owner prices them and puts them on sale.
    for (const v of last) {
      await api("PATCH", `/admin/variants/${v.id}`, admin, { retail_price: DECANT_PRICES[v.ml], is_active: true, stock: 20, stock_note: "walkthrough" });
    }
    const raw = last.find((v) => v.ml === 5)?.photo;
    if (raw) {
      await page.goto(SITE + raw);
      await shot(page, "c2-01-drawn-picture-real-photo-5ml-file");
      // The bottle stands on the right of the vials: that part is much darker than in the
      // generic picture (three atomizers, no perfume).
      await page.goto(SITE + "/");
      const dark = await page.evaluate(async ({ own, generic }) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((ok, bad) => {
            const i = new Image();
            i.onload = () => ok(i);
            i.onerror = () => bad(new Error(src));
            i.src = src;
          });
        const stats = async (src: string) => {
          const img = await load(src);
          const c = document.createElement("canvas");
          c.width = 300;
          c.height = 300;
          const g = c.getContext("2d")!;
          g.drawImage(img, 0, 0, 300, 300);
          const part = (x0: number, x1: number) => {
            const d = g.getImageData(x0, 40, x1 - x0, 230).data;
            let sum = 0;
            for (let k = 0; k < d.length; k += 4) sum += 0.299 * d[k] + 0.587 * d[k + 1] + 0.114 * d[k + 2];
            return Math.round(sum / (d.length / 4));
          };
          return { size: `${img.naturalWidth}x${img.naturalHeight}`, left: part(0, 150), right: part(190, 300) };
        };
        return { own: await stats(own), generic: await stats(generic) };
      }, { own: raw, generic: "/decants/5.webp" });
      note(`яркость картинок распива (0–255): своя ${JSON.stringify(dark.own)}, общая ${JSON.stringify(dark.generic)}`);
      expect.soft(dark.own.right, "the drawn picture has a dark bottle on the right").toBeLessThan(dark.generic.right - 15);
    }
  });

  await test.step("сайт: страница товара, «Распив» 5 мл — нарисованная картинка", async () => {
    await page.goto(`/products/${realId}`);
    await shot(page, "c2-02-site-desktop-real-bottle-selected");
    await page.getByRole("button", { name: /^Распив/ }).click();
    await page.getByRole("button", { name: /^5 мл/ }).click();
    await page.waitForTimeout(800);
    await shot(page, "c2-03-site-desktop-real-decant-5ml");
    const src = await page.locator('[data-slide] img').nth(1).getAttribute("src");
    note(`сайт: src картинки распива 5 мл: ${src}`);
    expect.soft(decodeURIComponent(src ?? ""), "the gallery shows the drawn picture").toContain(`/decants/${realId}/auto-`);
    const m = await newPage({ phone: true });
    await m.goto(`/products/${realId}`);
    await m.getByRole("button", { name: /^Распив/ }).click();
    await m.getByRole("button", { name: /^10 мл/ }).click();
    await m.waitForTimeout(800);
    await shot(m, "c2-04-site-phone-real-decant-10ml");
  });

  await test.step("приложение: экран товара, «Распив»", async () => {
    const m = await newPage({ phone: true });
    await openApp(m, `/product/${realId}`);
    await expect(m.getByText("Bleu Intense").first()).toBeVisible({ timeout: 30_000 });
    await m.getByRole("radio", { name: "Распив" }).click();
    await m.waitForTimeout(1200);
    await shot(m, "c2-05-app-real-decant");
  });

  await test.step("нарисованный флакон (PNG из теста) с распивами в создании", async () => {
    const brand = await newBrand(admin, "Studio Обход");
    const p = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: "Noir Drawn",
      image_url: fake.url,
      is_active: true,
      variants: [{ volume_ml: 50, retail_price: 41000, stock: 3 }, ...decantVolumes("none")],
    });
    const photos = await waitFor(async () => {
      const now = await decantPhotos(admin, p.id);
      return drawn(p.id)(now) ? now : null;
    }, 40_000);
    const last = photos ?? (await decantPhotos(admin, p.id));
    note(`нарисованный флакон: ${JSON.stringify(last)}`);
    expect.soft(drawn(p.id)(last), "the drawn PNG bottle gets its own decant pictures").toBe(true);
    await page.goto(`/products/${p.id}`);
    await page.getByRole("button", { name: /^Распив/ }).click();
    await page.getByRole("button", { name: /^3 мл/ }).click();
    await page.waitForTimeout(800);
    await shot(page, "c2-06-site-desktop-drawn-png-decant-3ml");
    const raw = last.find((v) => v.ml === 3)?.photo;
    if (raw) {
      await page.goto(SITE + raw);
      await shot(page, "c2-07-drawn-picture-png-3ml-file");
    }
  });

  await test.step("новое фото у старой карточки перерисовывает распивы", async () => {
    const brand = await newBrand(admin, "Later Обход");
    const p = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: "Sans Photo",
      is_active: true,
      variants: [{ volume_ml: 100, retail_price: 30000, stock: 3 }, ...decantVolumes("generic")],
    });
    await new Promise((r) => setTimeout(r, 3000));
    const before = await decantPhotos(admin, p.id);
    note(`без фото: ${JSON.stringify(before.map((v) => v.photo))}`);
    expect.soft(before.every((v) => v.photo === `/decants/${v.ml}.webp`), "no photo: the generic pictures stay").toBe(true);
    await api("PATCH", `/admin/products/${p.id}`, admin, { image_url: real.url });
    const after = await waitFor(async () => {
      const now = await decantPhotos(admin, p.id);
      return drawn(p.id)(now) ? now : null;
    }, 40_000);
    note(`после нового фото: ${JSON.stringify((after ?? (await decantPhotos(admin, p.id))).map((v) => v.photo))}`);
    expect.soft(!!after, "a new photo redraws the decants").toBe(true);
  });

  await test.step("админка сайта: карточка товара с распивами", async () => {
    await loginAsAdmin(page);
    await page.goto(`/admin/products/${realId}`);
    await page.waitForLoadState("networkidle");
    await shot(page, "c2-08-site-admin-product-card", { fullPage: true });
  });
});
