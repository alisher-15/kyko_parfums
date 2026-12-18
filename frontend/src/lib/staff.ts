import type { UserRole } from "./types";

/**
 * Who of the shop's staff sees which part of the admin panel. The API enforces the same table
 * (backend/app/permissions.py); here it only shapes the menu and the pages.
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

/** The staff roles a customer can be moved to from their row: never straight to the owner's. */
export const HIRE_ROLES: UserRole[] = ["cashier", "warehouse"];

/**
 * The roles «Пользователи» offers a user (`all`, in the order of ROLE_LABELS): a customer the
 * customer ones plus cashier and warehouse (to take an existing customer on as staff), a staff
 * member all. Giving a staff role always asks first, as in the app (mobile/src/lib/staff.ts).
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
    note += " Оптовые цены для этого аккаунта больше не действуют: сотрудники покупают по розничным.";
  }
  if (wholesaleRequested) note += " Заявка на опт закроется.";
  return note;
}

/** `area` null: the owner's alone (products, prices, suppliers, users, settings, figures). */
export function may(role: UserRole | null | undefined, area: Area | null): boolean {
  if (role === "admin") return true;
  return area !== null && !!role && (ACCESS[role] ?? []).includes(area);
}

export type AdminNavItem = { href: string; label: string; area: Area | null };

/**
 * The menu, in groups (the app's admin home has the same, mobile/src/lib/staff.ts). A group
 * whose items the role may not open is left out; «Настройки» is a group of one, with no heading.
 */
export const ADMIN_NAV_GROUPS: { title: string; items: AdminNavItem[] }[] = [
  {
    title: "Сегодня",
    items: [
      { href: "/admin", label: "Обзор", area: null },
      { href: "/admin/pos", label: "Касса", area: "till" },
      { href: "/admin/orders", label: "Заказы", area: "orders" },
    ],
  },
  {
    title: "Склад",
    items: [
      { href: "/admin/receipts", label: "Приёмка", area: "stock" },
      { href: "/admin/inventory", label: "Пересчёт", area: "stock" },
    ],
  },
  {
    title: "Каталог",
    items: [
      { href: "/admin/products", label: "Товары", area: null },
      { href: "/admin/products/decants", label: "Цены распивов", area: null },
      { href: "/admin/categories", label: "Разделы", area: null },
      { href: "/admin/brands", label: "Бренды", area: null },
      { href: "/admin/suppliers", label: "Поставщики", area: null },
      { href: "/admin/import", label: "Импорт", area: null },
    ],
  },
  {
    title: "Витрина",
    items: [
      { href: "/admin/home", label: "Главная страница", area: null },
      { href: "/admin/promotions", label: "Акции", area: null },
    ],
  },
  { title: "Покупатели", items: [{ href: "/admin/users", label: "Пользователи", area: null }] },
  { title: "Отчёты", items: [{ href: "/admin/analytics", label: "Аналитика", area: null }] },
  { title: "Настройки", items: [{ href: "/admin/settings", label: "Настройки", area: null }] },
];

export const ADMIN_NAV: AdminNavItem[] = ADMIN_NAV_GROUPS.flatMap((g) => g.items);

/**
 * Pages that are not in the menu: opened from another page, they belong to its item (the
 * highlighted item, and who may open them).
 */
const ADMIN_SUBPAGES: { href: string; label: string; of: string }[] = [
  // «Баннеры и сторис» is a button on «Акции».
  { href: "/admin/creatives", label: "Баннеры и сторис", of: "/admin/promotions" },
  // «Заказ поставщику» is a button on «Приёмка» (the owner's alone: `OWNER_PAGES`).
  { href: "/admin/receipts/order", label: "Заказ поставщику", of: "/admin/receipts" },
  // «Новый заказ» is a button on «Заказы» (the till's staff only: `TILL_PAGES`).
  { href: "/admin/orders/new", label: "Новый заказ", of: "/admin/orders" },
];

/** The menu's groups this role sees, with only the items it may open. */
export function navGroupsFor(role: UserRole | null | undefined) {
  return ADMIN_NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => may(role, n.area)) })).filter(
    (g) => g.items.length > 0,
  );
}

/** The menu item a page belongs to. */
export function navItemOf(pathname: string): AdminNavItem {
  const sub = ADMIN_SUBPAGES.find((p) => pathname.startsWith(p.href));
  if (sub) return ADMIN_NAV.find((n) => n.href === sub.of) ?? ADMIN_NAV[0];
  return (
    ADMIN_NAV.filter((n) => (n.href === "/admin" ? pathname === n.href : pathname.startsWith(n.href)))
      .sort((a, b) => b.href.length - a.href.length)[0] ?? ADMIN_NAV[0]
  );
}

/** Pages under a staff section that are the owner's alone (the API refuses them to staff). */
const OWNER_PAGES = ["/admin/receipts/order"];
/** Pages under «Заказы» that take money, the till's (owner and cashier; the warehouse gets 403). */
const TILL_PAGES = ["/admin/orders/new"];

/** Who may open a page: its menu item's area, the owner alone for `OWNER_PAGES`, the till's
 * staff for `TILL_PAGES`. */
export function areaOf(pathname: string): Area | null {
  const under = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
  if (OWNER_PAGES.some(under)) return null;
  if (TILL_PAGES.some(under)) return "till";
  return navItemOf(pathname).area;
}

/** The current page's name for the phone's «Меню» button: a sub-page's own, else its item's. */
export function pageLabelOf(pathname: string): string {
  return ADMIN_SUBPAGES.find((p) => pathname.startsWith(p.href))?.label ?? navItemOf(pathname).label;
}

/**
 * Where a member of staff starts: the owner on «Обзор», a cashier at the till, the warehouse on the
 * orders (fixed here rather than read off the menu's order, which may change).
 */
const LANDING = ["/admin", "/admin/pos", "/admin/orders", "/admin/receipts", "/admin/inventory"];

export function staffHome(role: UserRole | null | undefined): string {
  return LANDING.find((href) => may(role, navItemOf(href).area)) ?? "/";
}
