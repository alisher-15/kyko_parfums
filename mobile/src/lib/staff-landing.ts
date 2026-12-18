import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { splashContentReady } from "./splash";
import { AUTH_SCREENS, landsFrom, staffLanding } from "./staff";
import type { User } from "./types";

/**
 * The cashier and the warehouse don't need the shop's «Главная»: on app start and right after
 * sign-in they are taken to their own screen (`staffLanding`). Once per signed-in user per app
 * session: a staff member who then opens «Главная» themselves stays there. A deep link or a
 * notification tap that opened another screen is left alone (`landsFrom`).
 */
export function useStaffLanding(ready: boolean, user: User | null, pathname: string) {
  // The user the landing was decided for (made or not); null after a sign-out.
  const handled = useRef<number | null>(null);
  // Seen without a user this session: the next user is a fresh sign-in.
  const signedOut = useRef(false);
  const userId = user?.id ?? null;
  const role = user?.role;
  useEffect(() => {
    if (!ready) return;
    if (userId === null) {
      handled.current = null;
      signedOut.current = true;
      return;
    }
    if (handled.current === userId) return;
    // The sign-in sheet is still closing (`afterAuth`): decide on the screen under it.
    if (AUTH_SCREENS.includes(pathname)) return;
    const justSignedIn = signedOut.current;
    const target = staffLanding(role);
    if (!target || !landsFrom(pathname, justSignedIn)) {
      handled.current = userId;
      signedOut.current = false;
      return;
    }
    // After the navigators have mounted and `afterAuth` has settled. Moving on elsewhere first
    // (a `next` after sign-in) or a role read afresh cancels it, and the effect decides again.
    const timer = setTimeout(() => {
      handled.current = userId;
      signedOut.current = false;
      // With the anchor: the admin tab's stack is made as «Админка» with the till on top, even
      // when the tab hasn't been opened yet (Android's tabs mount lazily), so Back leads there.
      router.navigate(target, { withAnchor: true });
      // The splash waits for the home screen's banners, which this screen doesn't show.
      splashContentReady();
    }, 0);
    return () => clearTimeout(timer);
  }, [ready, userId, role, pathname]);
}
