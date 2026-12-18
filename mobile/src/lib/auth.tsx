import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { setAnalyticsStaff } from "./analytics";
import { ApiError, api, endSession, loadTokens, onSignedOut, setTokens } from "./api";
import { biometricSignIn, offerBiometricLogin } from "./biometrics";
import { claimGuestOrders } from "./guest-orders";
import { forgetPush, syncPush } from "./notifications";
import { isStaff } from "./staff";
import { prefs } from "./storage";
import type { TokenPair, User } from "./types";

const USER_KEY = "kyko.user";

export interface RegisterData {
  email: string;
  password: string;
  full_name?: string | null;
  phone?: string | null;
}

interface AuthState {
  /** The signed-in customer (the last known profile while offline), or null for a guest. */
  user: User | null;
  /** False until the saved session has been read: screens wait for it before loading prices. */
  ready: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (data: RegisterData) => Promise<User>;
  /** Face ID / the fingerprint (lib/biometrics.ts); null when the customer cancelled it. */
  loginWithBiometrics: () => Promise<User | null>;
  logout: () => Promise<void>;
  /** After the profile changed on the server (profile form, upgrade request). */
  setUser: (user: User) => void;
  /** After a password change: the server hands out new tokens and ends other sessions. */
  setSession: (pair: TokenPair) => Promise<void>;
  /** Re-read the profile, e.g. to see a role an admin has just granted. */
  reload: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUserState] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const roleRef = useRef<string | null>(null);

  // Prices depend on the role, so every cached response is dropped when it changes.
  const applyUser = useCallback(
    (next: User | null) => {
      setUserState(next);
      void prefs.set(USER_KEY, next);
      const role = next ? `${next.id}:${next.role}` : null;
      if (roleRef.current !== role) {
        roleRef.current = role;
        void queryClient.resetQueries();
      }
    },
    [queryClient],
  );

  const reload = useCallback(async () => {
    try {
      applyUser(await api<User>("/me"));
    } catch (err) {
      // 401 after a failed refresh: the session is over. Other errors: offline, keep it.
      if (err instanceof ApiError && err.status === 401) {
        await setTokens(null);
        applyUser(null);
      }
    }
  }, [applyUser]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const signedIn = await loadTokens();
      const cached = signedIn ? await prefs.get<User | null>(USER_KEY, null) : null;
      if (!alive) return;
      roleRef.current = cached ? `${cached.id}:${cached.role}` : null;
      setUserState(cached);
      setReady(true);
      if (signedIn) {
        await reload();
        void syncPush();
      }
    })();
    return () => {
      alive = false;
    };
  }, [reload]);

  // Returns the unsubscribe: the effect's cleanup.
  useEffect(() => {
    return onSignedOut(() => applyUser(null));
  }, [applyUser]);

  // Signed in (or registered, or back with a saved session): orders this phone placed as a
  // guest join the account, and «Мои заказы» reloads to show them.
  // The shop's own statistics leave staff out.
  const staffRole = isStaff(user?.role);
  useEffect(() => {
    setAnalyticsStaff(staffRole);
  }, [staffRole]);

  // Staff take none: the owner trying the shop as a guest keeps those orders guests'.
  const claimer = user && !isStaff(user.role) ? user.id : undefined;
  useEffect(() => {
    if (claimer === undefined) return;
    void claimGuestOrders().then((n) => {
      if (n > 0)
        void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "/orders" });
    });
  }, [claimer, queryClient]);

  const setSession = useCallback(
    async (pair: TokenPair) => {
      await setTokens(pair);
      applyUser(pair.user);
      // This phone now gets this customer's order notifications (if they are allowed).
      void syncPush();
    },
    [applyUser],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      const pair = await api<TokenPair>("/auth/login", { body: { email, password } });
      await setSession(pair);
      // Once per account on this phone: «Входить по Face ID?» (after the screen moves on).
      setTimeout(() => void offerBiometricLogin(pair.user.email), 600);
      return pair.user;
    },
    [setSession],
  );

  const register = useCallback(
    async (data: RegisterData) => {
      const pair = await api<TokenPair>("/auth/register", { body: data });
      await setSession(pair);
      setTimeout(() => void offerBiometricLogin(pair.user.email), 600);
      return pair.user;
    },
    [setSession],
  );

  const loginWithBiometrics = useCallback(async () => {
    const pair = await biometricSignIn();
    if (!pair) return null;
    await setSession(pair);
    return pair.user;
  }, [setSession]);

  const logout = useCallback(async () => {
    // Signed out at once, even offline: telling the shop to forget the phone's push token needs
    // no session and may take a while on a slow connection.
    void forgetPush();
    endSession();
    await setTokens(null);
    applyUser(null);
  }, [applyUser]);

  const value = useMemo<AuthState>(
    () => ({
      user,
      ready,
      login,
      register,
      loginWithBiometrics,
      logout,
      setUser: applyUser,
      setSession,
      reload,
    }),
    [user, ready, login, register, loginWithBiometrics, logout, applyUser, setSession, reload],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
