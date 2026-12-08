import { Stack } from "expo-router";
import { useTabBarInset } from "@/components/tab-stack";
import { colors, fonts } from "@/theme";

/**
 * Each tab's own stack. The shop's screens (a product, a section, the brands, the search, orders)
 * live in every tab at once: this folder's name lists the tabs, and a screen opens in the tab it
 * was opened from, so the tab bar stays under it, as Apple's HIG asks. Each tab's first screen
 * (its anchor) is in the tab's own folder: `(home)/index`, `(catalog)/catalog`, and so on.
 *
 * The keys are the group names WITHOUT parentheses (`home`, not `(home)`): with `(home)` nothing
 * matched, no tab had an anchor, and on a phone every tab opened its first screen in the list,
 * «Бренды». `npm run check:routes` fails when an anchor is missing, so keep it in CI.
 */
export const unstable_settings = {
  home: { anchor: "index" },
  catalog: { anchor: "catalog" },
  favorites: { anchor: "favorites" },
  cart: { anchor: "cart" },
  admin: { anchor: "admin/index" },
  account: { anchor: "account" },
};

/** The tab's first screen: the title on the left, as the tab's own name. */
const ROOTS: Record<string, { name: string; title: string }> = {
  "(home)": { name: "index", title: "Главная" },
  "(catalog)": { name: "catalog", title: "Каталог" },
  "(favorites)": { name: "favorites", title: "Избранное" },
  "(cart)": { name: "cart", title: "Корзина" },
  "(admin)": { name: "admin/index", title: "Админка" },
  "(account)": { name: "account", title: "Профиль" },
};

export default function TabStack({ segment }: { segment: string }) {
  // A tab's first screen leaves the room of the floating iOS tab bar free itself, so its list
  // scrolls under the glass; the screens opened on top of it simply end above the bar.
  const tabInset = useTabBarInset();
  const root = ROOTS[segment] ?? ROOTS["(home)"];
  return (
    <Stack
      // The anchor above is what the router uses; this keeps the tab's first screen first even
      // where a navigator is built without it.
      initialRouteName={root.name}
      screenOptions={{
        headerStyle: { backgroundColor: colors.cream },
        headerShadowVisible: false,
        headerTintColor: colors.ink,
        headerTitleStyle: { fontFamily: fonts.serif, fontSize: 22 },
        headerBackButtonDisplayMode: "minimal",
        contentStyle: { backgroundColor: colors.cream, paddingBottom: tabInset },
      }}
    >
      <Stack.Screen
        name={root.name}
        options={{
          title: root.title,
          headerShown: segment !== "(home)",
          headerTitleStyle: { fontFamily: fonts.serif, fontSize: 26 },
          headerTitleAlign: "left",
          contentStyle: { backgroundColor: colors.cream },
        }}
      />
      <Stack.Screen name="product/[id]" options={{ title: "" }} />
      {/* The search: opens from the home screen's field with the keyboard up. */}
      <Stack.Screen name="search" options={{ headerShown: false, animation: "fade" }} />
      <Stack.Screen name="collection" options={{ title: "Каталог" }} />
      <Stack.Screen name="categories" options={{ title: "Категории" }} />
      <Stack.Screen name="brands" options={{ title: "Бренды" }} />
      <Stack.Screen name="wholesale" options={{ title: "Оптовые цены" }} />
      <Stack.Screen name="orders/index" options={{ title: "Мои заказы" }} />
      <Stack.Screen name="orders/[id]" options={{ title: "Заказ" }} />
      {segment === "(cart)" && <Stack.Screen name="checkout" options={{ title: "Оформление" }} />}
      {segment === "(account)" && <Stack.Screen name="profile" options={{ title: "Профиль" }} />}
      {segment === "(account)" && (
        <Stack.Screen name="change-password" options={{ title: "Смена пароля" }} />
      )}
      {segment === "(account)" && (
        <Stack.Screen name="delete-account" options={{ title: "Удаление аккаунта" }} />
      )}
    </Stack>
  );
}
