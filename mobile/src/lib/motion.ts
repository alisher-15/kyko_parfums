import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Easing, Platform } from "react-native";

/** A strong ease-out for anything the finger starts: fast at once, settling softly. */
export const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/** The native driver isn't there in the web build. */
export const NATIVE_DRIVER = Platform.OS !== "web";

/** The phone's «Reduce Motion» / «Remove animations»: then nothing moves, only fades. */
export function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => live && setReduce(on));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/**
 * One haptic per choice, in the same moment as the visual change, never as the only feedback:
 * `select` when a value is picked (volume, tester, ₸/$), `tap` when something is kept or let go
 * (the heart). Nothing on the web build.
 */
export const haptic = {
  select() {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
  },
  tap() {
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  },
};
