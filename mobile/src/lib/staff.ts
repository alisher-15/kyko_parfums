import type { IconName } from "@/components/ui";
import type { UserRole } from "./types";

/**
 * Who of the shop's staff sees which part of the admin, as on the website
 * (frontend/src/lib/staff.ts, backend/app/permissions.py). The API enforces it; here it only
 * shapes the menu.
 */
export type Area = "till" | "orders" | "stock";

const ACCESS: Partial<Record<UserRole, Area[]>> = {
  cashier: ["till", "orders"],
  warehouse: ["stock", "orders"],
};

export const STAFF_ROLES: UserRole[] = ["admin", "cashier", "warehouse"];

export function isStaff(role: UserRole | null | undefined): boolean {
  return !!role && STAFF_ROLES.includes(role);
}

/** A customer's roles: a staff role is never one tap away on a customer's card (as on the site). */
export const CUSTOMER_ROLES: UserRole[] = ["retail", "wholesale", "bulk_wholesale"];

/**
 * The roles «Пользователи» offers a user: a customer only the customer ones, a staff member all
 * (`all`, in the order of ROLE_LABELS). Giving a staff role asks first (`isStaff` of the new one).
 */
export function roleChoices(current: UserRole, all: UserRole[]): UserRole[] {
  return isStaff(current) ? all : all.filter((r) => CUSTOMER_ROLES.includes(r));
}

/** `area` null: the owner's alone (products, prices, suppliers, users, settings, figures). */
export function may(role: UserRole | null | undefined, area: Area | null): boolean {
  if (role === "admin") return true;
  return area !== null && !!role && (ACCESS[role] ?? []).includes(area);
}

export interface AdminSection {
  href:
    | "/admin/overview"
    | "/admin/analytics"
    | "/admin/pos"
    | "/admin/orders"
    | "/admin/receipts"
    | "/admin/counts"
    | "/admin/products"
    | "/admin/categories"
    | "/admin/promotions"
    | "/admin/home"
    | "/admin/creatives"
    | "/admin/brands"
    | "/admin/users"
    | "/admin/import"
    | "/admin/suppliers"
    | "/admin/settings";
  title: string;
  hint: string;
  icon: IconName;
  area: Area | null;
  group: AdminGroup;
}

/** The admin home's groups, in this order (a group with nothing the role may open is not shown). */
export type AdminGroup = "sales" | "stock" | "catalog" | "marketing" | "reports" | "shop";

export const ADMIN_GROUPS: { key: AdminGroup; title: string }[] = [
  { key: "sales", title: "Продажи" },
  { key: "stock", title: "Склад" },
  { key: "catalog", title: "Каталог" },
  { key: "marketing", title: "Маркетинг" },
  { key: "reports", title: "Отчёты" },
  { key: "shop", title: "Магазин" },
];

/** The sections a role sees, grouped as on the admin home. */
export function groupedSections(
  role: UserRole | null | undefined,
): { key: AdminGroup; title: string; sections: AdminSection[] }[] {
  const mine = ADMIN_SECTIONS.filter((s) => may(role, s.area));
  return ADMIN_GROUPS.map((g) => ({
    ...g,
    sections: mine.filter((s) => s.group === g.key),
  })).filter((g) => g.sections.length > 0);
}

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    href: "/admin/overview",
    title: "Обзор",
    hint: "Выручка, заказы, склад",
    icon: "stats-chart-outline",
    area: null,
    group: "reports",
  },
  {
    href: "/admin/analytics",
    title: "Аналитика",
    hint: "Что смотрят, ищут и не находят",
    icon: "analytics-outline",
    area: null,
    group: "reports",
  },
  {
    href: "/admin/pos",
    title: "Продажа в магазине",
    hint: "Касса со сканером",
    icon: "cart-outline",
    area: "till",
    group: "sales",
  },
  {
    href: "/admin/orders",
    title: "Заказы и продажи",
    hint: "Статусы, сборка, возвраты",
    icon: "receipt-outline",
    area: "orders",
    group: "sales",
  },
  {
    href: "/admin/receipts",
    title: "Приёмка",
    hint: "Товар от поставщика",
    icon: "download-outline",
    area: "stock",
    group: "stock",
  },
  {
    href: "/admin/counts",
    title: "Инвентаризация",
    hint: "Пересчёт остатков",
    icon: "clipboard-outline",
    area: "stock",
    group: "stock",
  },
  {
    href: "/admin/products",
    title: "Товары",
    hint: "Цены, объёмы, фото",
    icon: "pricetag-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/categories",
    title: "Категории",
    hint: "Разделы и плитки на главной",
    icon: "grid-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/promotions",
    title: "Акции",
    hint: "Баннеры и скидки",
    icon: "megaphone-outline",
    area: null,
    group: "marketing",
  },
  {
    href: "/admin/home",
    title: "Главная страница",
    hint: "Порядок блоков и заголовки",
    icon: "home-outline",
    area: null,
    group: "marketing",
  },
  {
    href: "/admin/creatives",
    title: "Баннеры и сторис",
    hint: "Картинки по шаблону",
    icon: "image-outline",
    area: null,
    group: "marketing",
  },
  {
    href: "/admin/brands",
    title: "Бренды",
    hint: "Названия и логотипы",
    icon: "ribbon-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/users",
    title: "Пользователи",
    hint: "Роли, заявки на опт",
    icon: "people-outline",
    area: null,
    group: "shop",
  },
  {
    href: "/admin/import",
    title: "Импорт Excel",
    hint: "Каталог из файла",
    icon: "document-text-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/suppliers",
    title: "Поставщики",
    hint: "Прайсы и себестоимость",
    icon: "business-outline",
    area: null,
    group: "stock",
  },
  {
    href: "/admin/settings",
    title: "Настройки",
    hint: "Пороги, курс, Telegram",
    icon: "settings-outline",
    area: null,
    group: "shop",
  },
];
