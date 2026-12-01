import * as Device from "expo-device";
import * as LocalAuthentication from "expo-local-authentication";
import { useCallback, useEffect, useState } from "react";
import { Alert, Platform } from "react-native";
import { ApiError, api } from "./api";
import { secure } from "./storage";
import type { TokenPair } from "./types";

/**
 * Signing in by Face ID or a fingerprint, as in Kaspi: after a sign-in with the password the app
 * offers it once, and from then on the login screen signs in with the phone's own check, also
 * after «Выйти». The shop gives this phone a secret (`POST /me/device-logins`, backend
 * `DeviceLogin`); the phone keeps it in the Keychain/Keystore and sends it
 * (`POST /auth/device-login`) only after Face ID, Touch ID or the fingerprint said yes. A new
 * password, a block or «Вход по Face ID» turned off in the profile ends it. Not on the web build.
 */

/** What the phone can check: the system picks the face where there is one, else the finger. */
export type BiometricKind = "face" | "fingerprint" | "iris";

interface SavedLogin {
  secret: string;
  /** Whose it is: the login screen says so, and another account's sign-in replaces it. */
  email: string;
}

const SAVED_KEY = "kyko.deviceLogin";
// Accounts that said «Не сейчас» on this phone: they are not asked again (the profile still can).
const DECLINED_KEY = "kyko.deviceLoginDeclined";

export async function biometricKind(): Promise<BiometricKind | null> {
  if (Platform.OS === "web") return null;
  try {
    if (!(await LocalAuthentication.hasHardwareAsync())) return null;
    if (!(await LocalAuthentication.isEnrolledAsync())) return null;
    const types = await LocalAuthentication.supportedAuthenticationTypesAsync();
    if (types.includes(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION)) return "face";
    if (types.includes(LocalAuthentication.AuthenticationType.FINGERPRINT)) return "fingerprint";
    if (types.includes(LocalAuthentication.AuthenticationType.IRIS)) return "iris";
  } catch {
    // A phone that can't tell: no biometric sign-in, the password stays.
  }
  return null;
}

/** «Face ID» on an iPhone with a face, «Touch ID» with a finger; Android's own words otherwise. */
export function biometricName(kind: BiometricKind): string {
  if (Platform.OS === "ios") return kind === "face" ? "Face ID" : "Touch ID";
  return kind === "face" ? "распознавание лица" : kind === "iris" ? "радужку глаза" : "отпечаток";
}

/** «Войти по Face ID», «Войти по отпечатку»… */
export function biometricAction(kind: BiometricKind): string {
  if (Platform.OS === "ios") return `Войти по ${biometricName(kind)}`;
  return kind === "face"
    ? "Войти по лицу"
    : kind === "iris"
      ? "Войти по радужке"
      : "Войти по отпечатку";
}

async function savedLogin(): Promise<SavedLogin | null> {
  const raw = await secure.get(SAVED_KEY);
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as SavedLogin;
    return saved.secret && saved.email ? saved : null;
  } catch {
    return null;
  }
}

async function declined(): Promise<string[]> {
  try {
    return JSON.parse((await secure.get(DECLINED_KEY)) ?? "[]") as string[];
  } catch {
    return [];
  }
}

/** The phone's own check. The phone's passcode stands in after failed tries. */
async function confirm(promptMessage: string): Promise<boolean> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage,
    cancelLabel: "Отмена",
    fallbackLabel: "Ввести код-пароль",
  });
  return result.success;
}

/** Ask the shop for this phone's secret and keep it (another account's is forgotten first). */
async function makeSecret(email: string): Promise<void> {
  const previous = await savedLogin();
  if (previous) await forgetOnServer(previous.secret);
  const { secret } = await api<{ secret: string }>("/me/device-logins", {
    body: { name: Device.modelName ?? null },
  });
  await secure.set(SAVED_KEY, JSON.stringify({ secret, email } satisfies SavedLogin));
}

async function forgetOnServer(secret: string): Promise<void> {
  try {
    await api("/auth/device-logins/forget", { body: { secret } });
  } catch {
    // Offline: the secret is gone from the phone, and nobody else has it.
  }
}

/** Turn it on for the signed-in account, after the phone's check. */
export async function enableBiometricLogin(email: string): Promise<boolean> {
  const kind = await biometricKind();
  if (!kind) return false;
  if (!(await confirm(`Включить вход по ${biometricName(kind)}`))) return false;
  await makeSecret(email);
  return true;
}

/** Turn it off on this phone and at the shop. */
export async function disableBiometricLogin(): Promise<void> {
  const saved = await savedLogin();
  await secure.set(SAVED_KEY, null);
  if (saved) await forgetOnServer(saved.secret);
}

/**
 * After a new password the old secret no longer opens anything: the account that had it gets a
 * new one at once, with no question (the password was just typed).
 */
export async function renewBiometricLogin(email: string): Promise<void> {
  const saved = await savedLogin();
  if (saved?.email !== email) return;
  try {
    await makeSecret(email);
  } catch {
    await secure.set(SAVED_KEY, null);
  }
}

/** Forget it on this phone only (the account was deleted: the shop has already dropped it). */
export async function clearBiometricLogin(): Promise<void> {
  await secure.set(SAVED_KEY, null);
}

/**
 * The sign-in itself: the phone's check, then the secret for a new session. A secret the shop
 * no longer takes (a new password, a block) is forgotten, and the error says to use the password.
 * Null when the customer cancelled the check.
 */
export async function biometricSignIn(): Promise<TokenPair | null> {
  const saved = await savedLogin();
  const kind = await biometricKind();
  if (!saved || !kind) return null;
  if (!(await confirm("Вход в Kyko"))) return null;
  try {
    return await api<TokenPair>("/auth/device-login", { body: { secret: saved.secret } });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) await secure.set(SAVED_KEY, null);
    throw err;
  }
}

/**
 * Once, right after a sign-in with the password: «Входить по Face ID?». Not for an account that
 * already has it on this phone, or that said «Не сейчас» here before.
 */
export async function offerBiometricLogin(email: string): Promise<void> {
  const kind = await biometricKind();
  if (!kind) return;
  if ((await savedLogin())?.email === email) return;
  const no = await declined();
  if (no.includes(email)) return;
  const name = biometricName(kind);
  const yes = await new Promise<boolean>((resolve) =>
    Alert.alert(
      `Входить по ${name}?`,
      "Пароль больше не понадобится: приложение откроет аккаунт после проверки на этом телефоне.",
      [
        { text: "Не сейчас", style: "cancel", onPress: () => resolve(false) },
        { text: "Включить", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
  if (!yes) {
    await secure.set(DECLINED_KEY, JSON.stringify([...no, email].slice(-10)));
    return;
  }
  try {
    await enableBiometricLogin(email);
  } catch {
    // Offline or the shop said no: the profile's switch can try again.
  }
}

/** For the login screen and the profile: what the phone can do and whose sign-in is saved. */
export function useBiometricLogin(): {
  kind: BiometricKind | null;
  savedEmail: string | null;
  refresh: () => Promise<void>;
} {
  const [state, setState] = useState<{ kind: BiometricKind | null; savedEmail: string | null }>({
    kind: null,
    savedEmail: null,
  });
  const read = () =>
    Promise.all([biometricKind(), savedLogin()]).then(([kind, saved]) => ({
      kind,
      savedEmail: kind ? (saved?.email ?? null) : null,
    }));
  const refresh = useCallback(async () => setState(await read()), []);
  useEffect(() => {
    let alive = true;
    void read().then((next) => {
      if (alive) setState(next);
    });
    return () => {
      alive = false;
    };
  }, []);
  return { ...state, refresh };
}
