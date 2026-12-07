import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * The room a tab screen leaves free at the bottom of its scroll content. On iOS the system tab
 * bar floats over the screen (Liquid Glass on iOS 26) and the tab's safe area includes it; on
 * Android and the web the tab bar sits under the screen, so nothing.
 */
export function useTabBarInset(): number {
  const { bottom } = useSafeAreaInsets();
  return Platform.OS === "ios" ? bottom : 0;
}
