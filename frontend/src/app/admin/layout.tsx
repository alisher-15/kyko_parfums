"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { RequireAuth } from "@/components/RequireAuth";
import { ErrorBox } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { confirmLeave } from "@/lib/leave-guard";
import { STAFF_ROLES, areaOf, may, navGroupsFor, navItemOf, pageLabelOf, staffHome } from "@/lib/staff";


export default function AdminLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const role = user?.role;
  const allowed = may(role, areaOf(pathname));
  // The overview is the owner's: the rest of the staff start on their own first page.
  useEffect(() => {
    if (role && pathname === "/admin" && !allowed) router.replace(staffHome(role));
  }, [role, pathname, allowed, router]);
  // Phones show a «Меню» button with the page's name; the grouped list opens under it.
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    // A page opened from the menu closes it.
    setMenuPath(pathname);
    setMenuOpen(false);
  }
  const current = navItemOf(pathname).href;

  return (
    <RequireAuth roles={STAFF_ROLES}>
      <div className="min-h-screen bg-stone-50 lg:grid lg:grid-cols-[230px_1fr]">
        <aside aria-label="Меню админки" className="border-b border-line bg-ink text-stone-300 lg:sticky lg:top-0 lg:h-screen lg:border-r lg:border-b-0">
          <div className="flex items-center justify-between px-5 py-4 lg:block">
            <Link href="/" className="font-serif text-xl font-bold text-white">
              Kyko <span className="text-nacre">Admin</span>
            </Link>
            <div className="hidden truncate pt-1 text-xs text-stone-400 lg:block">{user?.email}</div>
            {/* Phones and tablets: the sidebar's bottom links are here instead. */}
            <div className="flex items-center gap-4 text-xs lg:hidden">
              <Link href="/" className="hover:text-white">
                ← На сайт
              </Link>
              <button onClick={() => confirmLeave() && logout()} className="hover:text-white">
                Выйти
              </button>
            </div>
          </div>
          <button
            type="button"
            className="mx-3 mb-3 flex w-[calc(100%-1.5rem)] items-center justify-between rounded-lg bg-white/10 px-3 py-2 text-sm text-white lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="admin-menu"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span>
              <span className="text-stone-400">Меню · </span>
              <span className="font-semibold">{pageLabelOf(pathname)}</span>
            </span>
            <span aria-hidden>{menuOpen ? "▲" : "▼"}</span>
          </button>
          <nav
            id="admin-menu"
            className={`${menuOpen ? "block" : "hidden"} max-h-[70vh] overflow-y-auto px-3 pb-3 text-sm lg:block lg:max-h-[calc(100vh-9rem)]`}
          >
            {navGroupsFor(role).map((g) => (
              <div key={g.title} className="mb-2">
                {/* A group of one with the item's own name needs no heading («Настройки»). */}
                {!(g.items.length === 1 && g.items[0].label === g.title) && (
                  <div className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-stone-500 uppercase">
                    {g.title}
                  </div>
                )}
                {g.items.map((n) => {
                  const active = n.href === current;
                  return (
                    <Link
                      key={n.href}
                      href={n.href}
                      aria-current={active ? "page" : undefined}
                      className={`block rounded-lg px-3 py-1.5 whitespace-nowrap ${
                        active ? "bg-white/10 font-semibold text-white" : "hover:bg-white/5 hover:text-white"
                      }`}
                    >
                      {n.label}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="hidden px-6 py-4 text-xs lg:absolute lg:bottom-0 lg:block">
            <Link href="/" className="block py-1 hover:text-white">
              ← На сайт
            </Link>
            <button onClick={() => confirmLeave() && logout()} className="py-1 hover:text-white">
              Выйти
            </button>
          </div>
        </aside>
        <div className="min-w-0 px-4 py-6 sm:px-8">
          {allowed ? (
            children
          ) : pathname === "/admin" ? null : (
            <ErrorBox>
              Нет доступа к этому разделу.{" "}
              <Link href={staffHome(role)} className="underline">
                К своим разделам
              </Link>
            </ErrorBox>
          )}
        </div>
      </div>
    </RequireAuth>
  );
}
