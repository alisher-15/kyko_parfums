import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_GROUPS,
  ADMIN_SECTIONS,
  AUTH_SCREENS,
  CUSTOMER_ROLES,
  groupedSections,
  hireNote,
  isPriceSwitch,
  isStaff,
  landsFrom,
  roleChoices,
  staffLanding,
} from "../src/lib/staff.ts";

const ALL = ["retail", "wholesale", "bulk_wholesale", "admin", "cashier", "warehouse"];

test("a customer's card offers the customer roles and cashier or warehouse, never the owner's", () => {
  for (const role of CUSTOMER_ROLES) {
    const choices = roleChoices(role, ALL);
    assert.deepEqual(choices, ["retail", "wholesale", "bulk_wholesale", "cashier", "warehouse"]);
    assert.equal(choices.includes("admin"), false);
  }
});

test("moving a customer between retail and wholesale is a price switch; to staff is not", () => {
  assert.equal(isPriceSwitch("retail", "wholesale"), true);
  assert.equal(isPriceSwitch("bulk_wholesale", "retail"), true);
  assert.equal(isPriceSwitch("retail", "retail"), false);
  assert.equal(isPriceSwitch("retail", "cashier"), false);
  assert.equal(isPriceSwitch("cashier", "retail"), false);
  assert.equal(isStaff("cashier"), true);
});

test("a staff member's card offers every role", () => {
  for (const role of ["admin", "cashier", "warehouse"]) {
    assert.deepEqual(roleChoices(role, ALL), ALL);
  }
});

const titles = (role) =>
  groupedSections(role).map((g) => [g.title, g.sections.map((s) => s.title)]);

test("every admin section sits in one of the admin home's groups", () => {
  const keys = ADMIN_GROUPS.map((g) => g.key);
  for (const s of ADMIN_SECTIONS) assert.ok(keys.includes(s.group), s.title);
  const shown = groupedSections("admin").flatMap((g) => g.sections);
  assert.equal(shown.length, ADMIN_SECTIONS.length);
});

test("the owner sees the website's menu groups in its order", () => {
  assert.deepEqual(titles("admin"), [
    ["Сегодня", ["Обзор", "Касса", "Заказы"]],
    ["Склад", ["Приёмка", "Пересчёт"]],
    ["Каталог", ["Товары", "Цены распивов", "Разделы", "Бренды", "Поставщики", "Импорт"]],
    ["Витрина", ["Главная страница", "Акции"]],
    ["Покупатели", ["Пользователи"]],
    ["Отчёты", ["Аналитика"]],
    ["Настройки", ["Настройки"]],
  ]);
});

test("a cashier and the warehouse see only their sections, empty groups left out", () => {
  assert.deepEqual(titles("cashier"), [["Сегодня", ["Касса", "Заказы"]]]);
  assert.deepEqual(titles("warehouse"), [
    ["Сегодня", ["Заказы"]],
    ["Склад", ["Приёмка", "Пересчёт"]],
  ]);
  assert.deepEqual(titles("retail"), []);
});

test("«Баннеры и сторис» is a button on «Акции», not a section", () => {
  assert.equal(
    ADMIN_SECTIONS.some((s) => s.href === "/admin/creatives"),
    false,
  );
});

test("taking a customer on as staff says what happens to their prices and request", () => {
  assert.equal(hireNote("cashier", false), "");
  assert.equal(hireNote("retail", false), " Покупатель станет сотрудником.");
  const wholesale = hireNote("wholesale", true);
  assert.match(wholesale, /Оптовые цены для этого аккаунта больше не действуют/);
  assert.match(wholesale, /Заявка на опт закроется/);
  assert.match(hireNote("bulk_wholesale", false), /Оптовые цены/);
});

test("the warehouse lands on the admin home, a cashier on the till, the owner stays", () => {
  assert.equal(staffLanding("warehouse"), "/admin");
  assert.equal(staffLanding("cashier"), "/admin/pos");
  assert.equal(staffLanding("admin"), null);
  for (const role of CUSTOMER_ROLES) assert.equal(staffLanding(role), null);
  assert.equal(staffLanding(null), null);
  assert.equal(staffLanding(undefined), null);
});

test("the landing leaves a deep link alone and follows a sign-in from «Профиль»", () => {
  assert.equal(landsFrom("/", false), true);
  assert.equal(landsFrom("/", true), true);
  assert.equal(landsFrom("/admin/orders/12", false), false);
  assert.equal(landsFrom("/product/5", true), false);
  assert.equal(landsFrom("/account", false), false);
  assert.equal(landsFrom("/account", true), true);
});

test("the landing never fires from another tab or a sign-in sheet, even right after sign-in", () => {
  for (const path of [
    "/cart",
    "/favorites",
    "/catalog",
    "/admin",
    "/admin/pos",
    "/account/orders",
  ]) {
    assert.equal(landsFrom(path, true), false, path);
    assert.equal(landsFrom(path, false), false, path);
  }
  for (const path of AUTH_SCREENS) assert.equal(landsFrom(path, true), false, path);
  assert.deepEqual(AUTH_SCREENS, ["/login", "/register", "/forgot-password"]);
});

test("only the cashier and the warehouse are taken anywhere: the owner keeps «Главная»", () => {
  const moved = ALL.filter((role) => staffLanding(role) !== null);
  assert.deepEqual(moved.sort(), ["cashier", "warehouse"]);
  // A cashier lands on a section of their own admin menu (the till), not on one they can't open.
  const cashierHrefs = groupedSections("cashier").flatMap((g) => g.sections.map((s) => s.href));
  assert.ok(cashierHrefs.includes(staffLanding("cashier")));
  assert.equal(staffLanding("warehouse"), "/admin");
});
