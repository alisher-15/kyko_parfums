import { devices } from "@playwright/test";
import { adminToken, api, expect, horizontalOverflow, loginAsAdmin, test } from "./support";

const phone = { ...devices["iPhone 13"] };

/** Text fields under 16px: iPhone Safari zooms the page into them when tapped and stays zoomed. */
function smallFields(page: import("@playwright/test").Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLInputElement>("input, select, textarea")]
      .filter((el) => !["checkbox", "radio", "range", "file", "hidden"].includes(el.type))
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => el.placeholder || el.name || el.type),
  );
}

/** Pages that scroll sideways or have fields that make the phone zoom in. */
async function overflowing(page: import("@playwright/test").Page, paths: string[]) {
  const wide: string[] = [];
  for (const path of paths) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const extra = await horizontalOverflow(page);
    if (extra > 0) wide.push(`${path} (+${extra}px)`);
    const small = await smallFields(page);
    if (small.length) wide.push(`${path}: поля мельче 16px (${small.join(", ")})`);
  }
  return wide;
}

test.describe("Телефон", () => {
  test("витрина без горизонтального скролла и увеличения на полях", async ({ openPage }) => {
    const coco = (await api("GET", "/products?q=coco")).items[0];
    const m = await openPage(phone);
    expect(await overflowing(m, ["/", "/catalog", `/products/${coco.id}`, "/cart", "/brands", "/contacts", "/login", "/register"])).toEqual(
      [],
    );
  });

  test("ленты главной: карточки одной ширины, фото одной высоты, длинный бренд не раздвигает карточку", async ({
    openPage,
  }) => {
    const admin = await adminToken();
    const tag = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    // A brand and a name with no room for them on a phone card, in «Выбор Kyko».
    const brand = await api("POST", "/admin/brands", admin, { name: `Marc-Antoine Barrois Paris ${tag}` });
    const product = await api("POST", "/admin/products", admin, {
      brand_id: brand.id,
      name: `Ganymedeextraitdeparfumintense${tag}`,
      is_active: true,
      is_new: true,
      variants: [{ volume_ml: 100, stock: 5, retail_price: 90000 }],
    });
    // And one with a short brand beside it: the rail must not hold the long one alone.
    const short = await api("POST", "/admin/brands", admin, { name: `J${tag.slice(-6)}` });
    const neighbour = await api("POST", "/admin/products", admin, {
      brand_id: short.id,
      name: "Poppy",
      is_active: true,
      is_new: true,
      variants: [{ volume_ml: 100, stock: 5, retail_price: 30000 }],
    });
    try {
      const m = await openPage(phone);
      await m.goto("/");
      const rail = m.getByRole("region", { name: "Выбор Kyko" });
      await expect(rail.locator(`a[href='/products/${product.id}']`)).toBeVisible();
      await expect(rail.locator(`a[href='/products/${neighbour.id}']`)).toBeVisible();
      const boxes = await rail.locator(":scope > div").evaluateAll((items) =>
        items.map((item) => {
          const card = item.querySelector("a")!;
          const photo = card.firstElementChild!;
          return {
            item: Math.round(item.getBoundingClientRect().width),
            card: Math.round(card.getBoundingClientRect().width),
            photo: Math.round(photo.getBoundingClientRect().height),
            left: item.getBoundingClientRect().left,
            right: card.getBoundingClientRect().right,
          };
        }),
      );
      expect(boxes.length).toBeGreaterThan(1);
      for (const b of boxes) {
        expect(b.card, "карточка шире своего места в ленте").toBe(b.item);
        expect(b.card).toBe(boxes[0].card);
        expect(b.photo).toBe(boxes[0].photo);
      }
      // An even gap (gap-4): each card ends 16px before the next one starts.
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].left - boxes[i - 1].right).toBeCloseTo(16, 0);
      expect(await horizontalOverflow(m)).toBe(0);
    } finally {
      for (const p of [product, neighbour]) await api("PATCH", `/admin/products/${p.id}`, admin, { is_new: false });
    }
  });

  test("админка без горизонтального скролла и увеличения на полях", async ({ openPage }) => {
    const m = await openPage(phone);
    await loginAsAdmin(m);
    const paths = [
      "/admin",
      "/admin/orders",
      "/admin/products",
      "/admin/products/1",
      "/admin/promotions",
      "/admin/promotions/new",
      "/admin/users",
      "/admin/pos",
      "/admin/receipts",
      "/admin/inventory",
      "/admin/import",
      "/admin/suppliers",
      "/admin/settings",
    ];
    expect(await overflowing(m, paths)).toEqual([]);
  });
});
