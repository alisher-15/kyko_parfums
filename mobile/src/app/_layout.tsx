import Ionicons from "@expo/vector-icons/Ionicons";
import {
  PlayfairDisplay_400Regular_Italic,
  PlayfairDisplay_500Medium,
  PlayfairDisplay_700Bold,
} from "@expo-google-fonts/playfair-display";
import {
  Montserrat_400Regular,
  Montserrat_500Medium,
  Montserrat_600SemiBold,
  Montserrat_700Bold,
} from "@expo-google-fonts/montserrat";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import { router, Stack, usePathname } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { WhatsAppButton } from "@/components/whatsapp-button";
import { AuthProvider, useAuth } from "@/lib/auth";
import { CartProvider } from "@/lib/cart";
import { CurrencyProvider } from "@/lib/currency";
import { FavoritesProvider } from "@/lib/favorites";
import { askStaffOnce, useNotificationTaps } from "@/lib/notifications";
import { isStaff } from "@/lib/staff";
import { useStaffLanding } from "@/lib/staff-landing";
import { splashContentReady, splashSessionReady } from "@/lib/splash";
import { useOtaUpdates } from "@/lib/updates";
import { ApiError } from "@/lib/api";
import { colors, fonts } from "@/theme";

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        // 4xx answers are final (not found, forbidden); retry only lost connections and 5xx.
        retry: (count, err) =>
          count < 2 && !(err instanceof ApiError && err.status >= 400 && err.status < 500),
      },
    },
  });
}

export default function RootLayout() {
  const [queryClient] = useState(makeQueryClient);
  const [fontsLoaded, fontError] = useFonts({
    PlayfairDisplay_400Regular_Italic,
    PlayfairDisplay_500Medium,
    PlayfairDisplay_700Bold,
    Montserrat_400Regular,
    Montserrat_500Medium,
    Montserrat_600SemiBold,
    Montserrat_700Bold,
    ...Ionicons.font,
  });

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <CurrencyProvider>
          <CartProvider>
            <FavoritesProvider>
              <StatusBar style="dark" />
              {(fontsLoaded || fontError) && <Navigation />}
            </FavoritesProvider>
          </CartProvider>
        </CurrencyProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

function Navigation() {
  const { ready, user } = useAuth();
  const staff = isStaff(user?.role);
  const pathname = usePathname();
  // The splash waits for the home screen's banners (lib/splash.ts); a link or a notification
  // that opens another screen first doesn't wait.
  useEffect(() => {
    if (!ready) return;
    splashSessionReady();
    if (pathname !== "/") splashContentReady();
    // Only the first screen counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  // Staff: a moment after the first screen shows, the phone asks about new-order notifications
  // (once). Customers are offered them after their order instead (lib/notifications.ts).
  useEffect(() => {
    if (!ready || !staff) return;
    const timer = setTimeout(() => void askStaffOnce(), 1200);
    return () => clearTimeout(timer);
  }, [ready, staff]);
  useNotificationTaps(ready);
  // The cashier and the warehouse start on their own screens, not the shop's home.
  useStaffLanding(ready, user, pathname);
  useOtaUpdates();
  if (!ready) return null;

  return (
    <View style={{ flex: 1 }}>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.cream },
          headerShadowVisible: false,
          headerTintColor: colors.ink,
          headerTitleStyle: { fontFamily: fonts.serif, fontSize: 20 },
          headerBackButtonDisplayMode: "minimal",
          contentStyle: { backgroundColor: colors.cream },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: "Главная" }} />
        {/* «Вы выбрали» after «В корзину»: the system's sheet, as tall as its content. */}
        <Stack.Screen
          name="added"
          options={{
            presentation: "formSheet",
            sheetAllowedDetents: "fitToContents",
            sheetGrabberVisible: true,
            headerShown: false,
            contentStyle: { backgroundColor: colors.cream },
          }}
        />
        <Stack.Screen name="login" options={{ title: "Вход", ...modal }} />
        <Stack.Screen name="register" options={{ title: "Регистрация", ...modal }} />
        <Stack.Screen name="forgot-password" options={{ title: "Восстановление", ...modal }} />
      </Stack>
      <WhatsAppButton />
    </View>
  );
}

/**
 * A modal sheet (sign-in, registration, password reset). iOS shows no back button on a modal, and
 * Apple's HIG wants a visible way out besides the swipe down: «Отмена» on the left. Android and
 * the web keep their back arrow.
 */
const modal = {
  presentation: "modal" as const,
  headerLeft:
    Platform.OS === "ios"
      ? () => (
          <Pressable
            accessibilityRole="button"
            hitSlop={10}
            onPress={() => router.back()}
            testID="modal-cancel"
          >
            <Text style={{ fontFamily: fonts.sansMedium, fontSize: 17, color: colors.gold }}>
              Отмена
            </Text>
          </Pressable>
        )
      : undefined,
};
