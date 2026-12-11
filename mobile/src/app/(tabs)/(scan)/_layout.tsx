import { Stack } from "expo-router";
import { colors, fonts } from "@/theme";

/**
 * The staff's «Скан» tab: one screen, the camera and the summary of what it read. Its header looks
 * like the other tabs' first screens (`(home,catalog,…)/_layout.tsx`); what the summary opens
 * (the product card, «Товары») opens in «Админка».
 */
export default function ScanStack() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.cream },
        headerShadowVisible: false,
        headerTintColor: colors.ink,
        headerTitleStyle: { fontFamily: fonts.serif, fontSize: 26 },
        headerTitleAlign: "left",
        contentStyle: { backgroundColor: colors.cream },
      }}
    >
      <Stack.Screen name="scan" options={{ title: "Скан" }} />
    </Stack>
  );
}
