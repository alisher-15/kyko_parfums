import { useEffect, useState } from "react";
import { DECANT_MULTIPLIER, TESTER_DISCOUNT } from "./decant-prices";
import { prefs } from "./storage";

// What the owner last typed on this phone, offered again next time: the decants' multiplier and
// the tester's discount (the site keeps the same in the browser).

export const MULTIPLIER_KEY = "kyko.admin.decant-multiplier";
export const TESTER_DISCOUNT_KEY = "kyko.admin.tester-discount";

/**
 * A number remembered on the phone, as a field's text: the default until the stored one loads
 * (or the owner types), `remember` keeps the one used.
 */
export function useRememberedNumber(key: string, fallback: number, max: number) {
  const [text, setText] = useState<string | null>(null);
  const [stored, setStored] = useState(String(fallback));
  useEffect(() => {
    let alive = true;
    void prefs.get<number>(key, fallback).then((n) => {
      if (alive && n > 0 && n <= max) setStored(String(n));
    });
    return () => {
      alive = false;
    };
  }, [key, fallback, max]);
  return {
    text: text ?? stored,
    setText,
    remember: (n: number) => {
      if (n > 0 && n <= max) void prefs.set(key, n);
    },
  };
}

export const useMultiplier = () => useRememberedNumber(MULTIPLIER_KEY, DECANT_MULTIPLIER, 20);
export const useTesterDiscount = () =>
  useRememberedNumber(TESTER_DISCOUNT_KEY, TESTER_DISCOUNT, 99);
