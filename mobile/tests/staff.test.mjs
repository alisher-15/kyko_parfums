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
