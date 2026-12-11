import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_GROUPS,
  ADMIN_SECTIONS,
  CUSTOMER_ROLES,
  groupedSections,
  isStaff,
  roleChoices,
} from "../src/lib/staff.ts";

const ALL = ["retail", "wholesale", "bulk_wholesale", "admin", "cashier", "warehouse"];

test("a customer's card offers only the customer roles", () => {
  for (const role of CUSTOMER_ROLES) {
    const choices = roleChoices(role, ALL);
    assert.deepEqual(choices, ["retail", "wholesale", "bulk_wholesale"]);
    assert.equal(choices.some(isStaff), false);
  }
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

test("the owner sees all six groups in order", () => {
  assert.deepEqual(titles("admin"), [
    ["Продажи", ["Продажа в магазине", "Заказы и продажи"]],
    ["Склад", ["Приёмка", "Инвентаризация", "Поставщики"]],
    ["Каталог", ["Товары", "Категории", "Бренды", "Импорт Excel"]],
    ["Маркетинг", ["Акции", "Главная страница", "Баннеры и сторис"]],
    ["Отчёты", ["Обзор", "Аналитика"]],
    ["Магазин", ["Пользователи", "Настройки"]],
  ]);
});

test("a cashier and the warehouse see only their sections, empty groups left out", () => {
  assert.deepEqual(titles("cashier"), [["Продажи", ["Продажа в магазине", "Заказы и продажи"]]]);
  assert.deepEqual(titles("warehouse"), [
    ["Продажи", ["Заказы и продажи"]],
    ["Склад", ["Приёмка", "Инвентаризация"]],
  ]);
  assert.deepEqual(titles("retail"), []);
});
