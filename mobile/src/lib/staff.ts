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

/** A customer's roles. */
export const CUSTOMER_ROLES: UserRole[] = ["retail", "wholesale", "bulk_wholesale"];

/** The staff roles a customer can be moved to from their card: never straight to the owner's. */
export const HIRE_ROLES: UserRole[] = ["cashier", "warehouse"];

/**
 * The roles «Пользователи» offers a user (`all`, in the order of ROLE_LABELS): a customer the
 * customer ones plus cashier and warehouse (to take an existing customer on as staff), a staff
 * member all. Giving a staff role always asks first (`isStaff` of the new one), as on the site.
 */
export function roleChoices(current: UserRole, all: UserRole[]): UserRole[] {
  if (isStaff(current)) return all;
  return all.filter((r) => CUSTOMER_ROLES.includes(r) || HIRE_ROLES.includes(r));
}

/** Moving a customer between retail and wholesale prices asks first: their prices change. */
export function isPriceSwitch(from: UserRole, to: UserRole): boolean {
  return from !== to && CUSTOMER_ROLES.includes(from) && CUSTOMER_ROLES.includes(to);
}

/**
 * What the staff-role confirm adds when a customer is taken on (site and app say the same):
 * staff buy at retail prices, and a pending wholesale request closes (the server clears it).
 */
export function hireNote(from: UserRole, wholesaleRequested: boolean): string {
  if (isStaff(from)) return "";
  let note = " Покупатель станет сотрудником.";
  if (from !== "retail") {
    note +=
      " Оптовые цены для этого аккаунта больше не действуют: сотрудники покупают по розничным.";
  }
  if (wholesaleRequested) note += " Заявка на опт закроется.";
  return note;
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
    | "/admin/products/decants"
    | "/admin/categories"
    | "/admin/promotions"
    | "/admin/home"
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

/**
 * The admin home's groups, in this order, as the website's menu (frontend/src/lib/staff.ts
 * ADMIN_NAV_GROUPS); a group with nothing the role may open is not shown. «Баннеры и сторис» is
 * a button on «Акции», not a section.
 */
export type AdminGroup =
  "today" | "stock" | "catalog" | "showcase" | "customers" | "reports" | "settings";

export const ADMIN_GROUPS: { key: AdminGroup; title: string }[] = [
  { key: "today", title: "Сегодня" },
  { key: "stock", title: "Склад" },
  { key: "catalog", title: "Каталог" },
  { key: "showcase", title: "Витрина" },
  { key: "customers", title: "Покупатели" },
  { key: "reports", title: "Отчёты" },
  { key: "settings", title: "Настройки" },
];

/** The sections a role sees, grouped and ordered as on the admin home. */
export function groupedSections(
  role: UserRole | null | undefined,
): { key: AdminGroup; title: string; sections: AdminSection[] }[] {
  const mine = ADMIN_SECTIONS.filter((s) => may(role, s.area));
  return ADMIN_GROUPS.map((g) => ({
    ...g,
    sections: mine.filter((s) => s.group === g.key),
  })).filter((g) => g.sections.length > 0);
}

/** In the order of the groups, and within each as the website's menu lists them. */
export const ADMIN_SECTIONS: AdminSection[] = [
  {
    href: "/admin/overview",
    title: "Обзор",
    hint: "Выручка, заказы, склад",
    icon: "stats-chart-outline",
    area: null,
    group: "today",
  },
  {
    href: "/admin/pos",
    title: "Касса",
    hint: "Продажа в магазине со сканером",
    icon: "cart-outline",
    area: "till",
    group: "today",
  },
  {
    href: "/admin/orders",
    title: "Заказы",
    hint: "Статусы, сборка, возвраты",
    icon: "receipt-outline",
    area: "orders",
    group: "today",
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
    title: "Пересчёт",
    hint: "Остатки по факту",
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
    href: "/admin/products/decants",
    title: "Цены распивов",
    hint: "Цена за мл для распивов",
    icon: "water-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/categories",
    title: "Разделы",
    hint: "Дерево каталога и плитки",
    icon: "grid-outline",
    area: null,
    group: "catalog",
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
    href: "/admin/suppliers",
    title: "Поставщики",
    hint: "Прайсы и себестоимость",
    icon: "business-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/import",
    title: "Импорт",
    hint: "Каталог из Excel",
    icon: "document-text-outline",
    area: null,
    group: "catalog",
  },
  {
    href: "/admin/home",
    title: "Главная страница",
    hint: "Порядок блоков и заголовки",
    icon: "home-outline",
    area: null,
    group: "showcase",
  },
  {
    href: "/admin/promotions",
    title: "Акции",
    hint: "Баннеры, скидки, сторис",
    icon: "megaphone-outline",
    area: null,
    group: "showcase",
  },
  {
    href: "/admin/users",
    title: "Пользователи",
    hint: "Роли, заявки на опт",
    icon: "people-outline",
    area: null,
    group: "customers",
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
    href: "/admin/settings",
    title: "Настройки",
    hint: "Распивы, курс, Telegram",
    icon: "settings-outline",
    area: null,
    group: "settings",
  },
];

/**
 * Where a staff member lands when the app starts or right after sign-in, instead of the shop's
 * «Главная» they don't need: the warehouse on the admin home, a cashier straight on the till (with
 * the admin home under it, so Back leads there). The owner keeps the shop's home; null: stay.
 */
export function staffLanding(role: UserRole | null | undefined): "/admin" | "/admin/pos" | null {
  if (role === "warehouse") return "/admin";
  if (role === "cashier") return "/admin/pos";
  return null;
}

/** The sign-in sheets: the landing waits until they have closed. */
export const AUTH_SCREENS = ["/login", "/register", "/forgot-password"];

/**
 * Whether the landing may take the staff member away from `pathname`. On app start only from the
 * shop's home (a link or a notification tap that opened another screen is left alone); right
 * after sign-in also from «Профиль», where the sign-in starts.
 */
export function landsFrom(pathname: string, justSignedIn: boolean): boolean {
  return pathname === "/" || (justSignedIn && pathname === "/account");
}
