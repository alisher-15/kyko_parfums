"use client";

import { useEffect } from "react";

/** What a guarded page asks before it is left with unsaved changes (also for an in-page step
 * that would drop them, like the product page's «Создать похожий»). */
export const LEAVE_QUESTION = "Изменения не сохранены. Уйти без сохранения?";

/** Marks the extra history entry a guarded page adds, so the browser's Back can ask first. */
const GUARD = "kykoLeaveGuard";

/** The question of the guarded page shown now, if any (for «Выйти» and other code navigation). */
let guarding: string | null = null;
/** The page (href) that has the extra entry above its own one. */
let extra: string | null = null;
let listening = false;

/**
 * For a button that leaves by code (the admin's «Выйти»): asks the open page's question when it
 * has unsaved changes. True when leaving is fine.
 */
export function confirmLeave(): boolean {
  return guarding === null || window.confirm(guarding);
}

function guarded(state: unknown): boolean {
  return typeof state === "object" && state !== null && GUARD in state;
}

function pushExtra() {
  // Next copies its own history state into an entry pushed this way, and keeps the page.
  window.history.pushState({ [GUARD]: true }, "");
  extra = window.location.href;
}

/**
 * Back from the extra entry lands on the page's own one (the same address, so Next keeps the
 * page as it is): with unsaved changes it asks, yes goes back once more and no puts the extra
 * entry back; with none (saved meanwhile) it just goes back once more, so one Back is enough.
 */
function onPopState() {
  if (guarded(window.history.state)) return; // Forward onto the extra entry
  const fromExtra = extra !== null && window.location.href === extra;
  extra = null;
  if (!fromExtra) return;
  if (guarding === null || window.confirm(guarding)) window.history.back();
  else pushExtra();
}

/**
 * Asks before leaving a page with unsaved changes: the browser's own question on a reload, a
 * closed tab or a typed address (beforeunload), and `message` on a click on a link of the site
 * (the admin menu, «Акции» and the like are Next links, which beforeunload doesn't see), on the
 * browser's Back (`onPopState`) and on «Выйти» (`confirmLeave`). The click is caught before
 * React's handlers, so a declined question leaves Next nothing to do.
 */
export function useLeaveGuard(dirty: boolean, message = LEAVE_QUESTION) {
  useEffect(() => {
    if (!dirty) return;
    guarding = message;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers show the question only when returnValue is set.
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return;
      if (link.target && link.target !== "_self") return;
      if (link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin !== window.location.origin) return;
      if (to.pathname === window.location.pathname && to.search === window.location.search) return;
      if (!window.confirm(message)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    if (!listening) {
      listening = true;
      window.addEventListener("popstate", onPopState);
    }
    if (extra !== window.location.href || !guarded(window.history.state)) pushExtra();
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      guarding = null;
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, message]);
}
