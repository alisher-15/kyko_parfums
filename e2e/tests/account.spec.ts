import {
  adminToken,
  api,
  call,
  ensureStock,
  expect,
  fromBackendLog,
  login,
  newCustomer,
  placeOrder,
  product,
  test,
  uniqueEmail,
} from "./support";

type Variant = { stock: number };
// Exact stock is admin data (customers see a level): read it through the admin API.
const totalStock = async (productId: number) =>
  (await api("GET", `/admin/products/${productId}`, await adminToken())).variants.reduce(
    (s: number, v: Variant) => s + v.stock,
    0,
  );

test("новый покупатель: регистрация, заказ, отмена, профиль, пароль, заявка на опт", async ({ page }) => {
  const admin = await adminToken();
  const coco = await product(admin, "coco");
  for (const v of coco.variants) await ensureStock(admin, v, 5);
  const email = uniqueEmail("buyer");

  await test.step("товар в корзине, регистрация возвращает к оформлению", async () => {
    await page.goto(`/products/${coco.id}`);
    await page.getByRole("button", { name: "В корзину" }).click();
    await expect(page.getByText("Добавлено в корзину")).toBeVisible();
    await page.goto("/register?next=/checkout");
    await page.getByLabel("Имя").fill("Аудит Тестов");
    await page.getByLabel("Телефон").fill("+7 701 111 22 33");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Пароль").fill("buyer-pass-1");
    await page.getByLabel(/согласие на обработку/).check();
    await page.getByRole("button", { name: "Зарегистрироваться" }).click();
    await page.waitForURL("**/checkout");
  });

  const stockBefore = await totalStock(coco.id);
  let orderId = 0;
  await test.step("оформление заказа списывает остаток", async () => {
    await page.getByLabel("Город").fill("Алматы");
    await page.getByLabel("Адрес").fill("пр. Абая, 10");
    await page.getByLabel(/согласие на обработку/).check();
    await page.getByRole("button", { name: /Подтвердить заказ/ }).click();
    await page.waitForURL(/\/account\/orders\/\d+/);
    await expect(page.getByText(/Спасибо! Заказ №/)).toBeVisible();
    orderId = Number(new URL(page.url()).pathname.split("/").pop());
    expect(await totalStock(coco.id)).toBe(stockBefore - 1);
  });

  await test.step("покупатель отменяет новый заказ, товар возвращается", async () => {
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Отменить заказ" }).click();
    await expect(page.getByText("Отменён").first()).toBeVisible();
    expect((await api("GET", `/admin/orders/${orderId}`, admin)).status).toBe("cancelled");
    expect(await totalStock(coco.id)).toBe(stockBefore);
  });

  await test.step("история заказов", async () => {
    await page.goto("/account/orders");
    await expect(page.locator(`a[href='/account/orders/${orderId}']`).filter({ visible: true }).first()).toBeVisible();
  });

  await test.step("профиль сохраняется", async () => {
    await page.goto("/account");
    await page.getByLabel("Компания", { exact: true }).fill("ИП Аудит");
    await page.getByRole("button", { name: "Сохранить" }).click();
    await expect(page.getByText("Сохранено")).toBeVisible();
  });

  await test.step("смена пароля", async () => {
    await page.getByLabel("Текущий пароль").fill("buyer-pass-1");
    await page.getByLabel("Новый пароль").fill("buyer-pass-2");
    await page.getByRole("button", { name: "Изменить пароль" }).click();
    await expect(page.getByText("Пароль изменён")).toBeVisible();
    const res = await api("POST", "/auth/login", null, { email, password: "buyer-pass-2" });
    expect(res.user.email).toBe(email);
  });

  await test.step("заявка на опт берёт компанию и телефон из профиля", async () => {
    await expect(page.getByLabel("Компания / ИП")).toHaveValue("ИП Аудит");
    await page.getByRole("button", { name: "Запросить оптовые цены" }).click();
    await expect(page.getByText(/Заявка на «Опт» отправлена/)).toBeVisible();
    const users = await api("GET", `/admin/users?q=${encodeURIComponent(email)}`, admin);
    expect(users.items[0].requested_role).toBe("wholesale");
  });
});

test("восстановление пароля по ссылке из письма", async ({ page }) => {
  const customer = await newCustomer("forgot");
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(customer.email);
  await page.getByRole("button", { name: "Отправить ссылку" }).click();
  await expect(page.getByText(/Если такой email зарегистрирован/)).toBeVisible();

  // Without SMTP the backend writes the email to its log.
  const escaped = customer.email.replace(/[.+]/g, "\\$&");
  const [, token] = await fromBackendLog(new RegExp(`email to ${escaped}:[\\s\\S]*?reset-password\\?token=([\\w-]+)`));
  await page.goto(`/reset-password?token=${token}`);
  await page.getByLabel("Новый пароль").fill("brand-new-pass");
  await page.getByLabel("Повторите пароль").fill("brand-new-pass");
  await page.getByRole("button", { name: "Сохранить пароль" }).click();
  await expect(page.getByText("Пароль изменён.")).toBeVisible();
  expect((await api("POST", "/auth/login", null, { email: customer.email, password: "brand-new-pass" })).user.email).toBe(
    customer.email,
  );
});

test("удаление аккаунта: вход закрыт, заказы остаются; политика конфиденциальности в подвале", async ({
  page,
}) => {
  const admin = await adminToken();
  const coco = await product(admin, "coco");
  await ensureStock(admin, coco.variants[0], 1);
  const customer = await newCustomer("delete");
  const order = await placeOrder(customer.token, [{ variant_id: coco.variants[0].id, quantity: 1 }]);
  await login(page, customer.email, customer.password);

  await test.step("неверный пароль не удаляет аккаунт", async () => {
    await page.goto("/account");
    await page.getByText("Удалить аккаунт", { exact: true }).click();
    await page.getByLabel("Пароль для подтверждения").fill("not-my-password");
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Удалить аккаунт навсегда" }).click();
    await expect(page.getByText("Пароль указан неверно")).toBeVisible();
  });

  await test.step("верный пароль: аккаунт удалён, вход больше не работает", async () => {
    await page.getByLabel("Пароль для подтверждения").fill(customer.password);
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Удалить аккаунт навсегда" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    const r = await call("POST", "/auth/login", null, {
      email: customer.email,
      password: customer.password,
    });
    expect(r.status).toBe(401);
    // The order is the shop's sales record: it stays, with the contacts given at checkout.
    const kept = await api("GET", `/admin/orders/${order.id}`, admin);
    expect(kept.contact_phone).toBeTruthy();
  });

  await test.step("ссылка на политику конфиденциальности в подвале", async () => {
    await page.getByRole("link", { name: "Политика конфиденциальности" }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole("heading", { name: "Политика конфиденциальности" })).toBeVisible();
    await expect(page.getByText("Профиль → Удалить аккаунт")).toBeVisible();
  });
});

test("заказ без регистрации переходит в кабинет, когда покупатель регистрируется на том же устройстве", async ({ page }) => {
  const admin = await adminToken();
  const coco = await product(admin, "coco");
  for (const v of coco.variants) await ensureStock(admin, v, 5);

  // A guest orders.
  await page.goto(`/products/${coco.id}`);
  await page.getByRole("button", { name: "В корзину" }).click();
  await expect(page.getByText("Добавлено в корзину")).toBeVisible();
  await page.goto("/checkout");
  await page.getByLabel("Имя и фамилия").fill("Гость Потом Покупатель");
  await page.getByLabel("Телефон").fill(`8${`7${String(Date.now()).slice(-9)}`}`);
  await page.getByLabel("Город").fill("Алматы");
  await page.getByLabel("Адрес").fill("пр. Абая, 2");
  await page.getByLabel(/согласие на обработку/).check();
  await page.getByRole("button", { name: /^Подтвердить заказ/ }).click();
  await page.waitForURL(/\/orders\/\d+\?key=.+&created=1$/);
  const guestLink = new URL(page.url());
  const orderId = Number(guestLink.pathname.split("/").pop());

  // Then registers in the same browser: the order is in «Мои заказы».
  await page.goto("/register");
  await page.getByLabel("Имя").fill("Гость Потом Покупатель");
  await page.getByLabel("Email").fill(uniqueEmail("claim"));
  await page.getByLabel("Пароль").fill("buyer-pass-1");
  await page.getByLabel(/согласие на обработку/).check();
  await page.getByRole("button", { name: "Зарегистрироваться" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/register"));
  await page.goto("/account/orders");
  await expect(page.locator(`a[href='/account/orders/${orderId}']`).filter({ visible: true }).first()).toBeVisible();
  expect((await api("GET", `/admin/orders/${orderId}`, admin)).user_email).not.toBeNull();

  // The old guest link now opens the order in the account.
  await page.goto(`${guestLink.pathname}?key=${guestLink.searchParams.get("key")}`);
  await page.waitForURL(`**/account/orders/${orderId}`);
  await expect(page.getByRole("heading", { name: new RegExp(`Заказ № ${orderId}`) })).toBeVisible();
});
