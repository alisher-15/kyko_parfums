import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router/js-tabs";
import { NativeTabs } from "expo-router/native-tabs";
import type { ComponentProps } from "react";
import { Platform, type ColorValue } from "react-native";
import { JewelTabBar } from "@/components/tab-bar";
import { useAuth } from "@/lib/auth";
import { useCart } from "@/lib/cart";
import { isStaff } from "@/lib/staff";
import { useFavorites } from "@/lib/favorites";
import { colors, fonts } from "@/theme";

type IconName = ComponentProps<typeof Ionicons>["name"];

function icon(active: IconName, idle: IconName) {
  function TabIcon({
    focused,
    color,
    size,
  }: {
    focused: boolean;
    color: ColorValue;
    size: number;
  }) {
    return <Ionicons name={focused ? active : idle} size={size} color={color as string} />;
  }
  return TabIcon;
}

/**
 * iOS: the system's own tab bar (UITabBarController), Liquid Glass on iOS 26; it stays as it is
 * while the page scrolls. The tabs' screens scroll under it and leave its room free themselves
 * (`useTabBarInset`), so the system's automatic insets are off.
 */
function SystemTabs({
  cart,
  favorites,
  staff,
}: {
  cart: number;
  favorites: number;
  staff: boolean;
}) {
  return (
    <NativeTabs tintColor={colors.gold} minimizeBehavior="never">
      <NativeTabs.Trigger name="(home)" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf={{ default: "house", selected: "house.fill" }} />
        <NativeTabs.Trigger.Label>Главная</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(catalog)" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon
          sf={{ default: "square.grid.2x2", selected: "square.grid.2x2.fill" }}
        />
        <NativeTabs.Trigger.Label>Каталог</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      {/* The staff shop at the till, not here: no favorites and no cart for them. */}
      <NativeTabs.Trigger name="(favorites)" hidden={staff} disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf={{ default: "heart", selected: "heart.fill" }} />
        <NativeTabs.Trigger.Label>Избранное</NativeTabs.Trigger.Label>
        {/* Expo Router reads any non-empty children as the value and ignores `hidden`, and the
            string "0" is non-empty: with nothing to count the badge gets no children at all. */}
        <NativeTabs.Trigger.Badge hidden={!favorites}>
          {favorites ? String(favorites) : undefined}
        </NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        name="(cart)"
        hidden={staff}
        disableAutomaticContentInsets
        testID="tab-cart"
      >
        <NativeTabs.Trigger.Icon sf={{ default: "bag", selected: "bag.fill" }} />
        <NativeTabs.Trigger.Label>Корзина</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!cart}>
          {cart ? (cart > 99 ? "99+" : String(cart)) : undefined}
        </NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      {/* Staff only: one tap opens the camera, a scan shows the volume's summary. */}
      <NativeTabs.Trigger
        name="(scan)"
        hidden={!staff}
        disableAutomaticContentInsets
        testID="tab-scan"
      >
        <NativeTabs.Trigger.Icon sf="barcode.viewfinder" />
        <NativeTabs.Trigger.Label>Скан</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      {/* Staff only: owner, cashier, warehouse (lib/staff.ts). */}
      <NativeTabs.Trigger
        name="(admin)"
        hidden={!staff}
        disableAutomaticContentInsets
        testID="tab-admin"
      >
        <NativeTabs.Trigger.Icon sf={{ default: "briefcase", selected: "briefcase.fill" }} />
        <NativeTabs.Trigger.Label>Админка</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(account)" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf={{ default: "person", selected: "person.fill" }} />
        <NativeTabs.Trigger.Label>Профиль</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}

export default function TabsLayout() {
  const { count } = useCart();
  const { user } = useAuth();
  const favorites = useFavorites();
  if (Platform.OS === "ios") {
    return <SystemTabs cart={count} favorites={favorites.ids.length} staff={isStaff(user?.role)} />;
  }
  // Android and the web: the velvet pill (components/tab-bar.tsx). Each tab's header comes from
  // its own stack (`(home,catalog,…)/_layout.tsx`), as on iOS.
  return (
    <Tabs
      tabBar={(props) => <JewelTabBar {...props} />}
      screenOptions={{
        tabBarActiveTintColor: colors.gold,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontFamily: fonts.sansMedium, fontSize: 10, letterSpacing: 0.3 },
        tabBarStyle: { backgroundColor: colors.cream, borderTopColor: colors.line },
        tabBarBadgeStyle: {
          backgroundColor: colors.velvet,
          color: colors.white,
          fontFamily: fonts.sansBold,
          fontSize: 11,
        },
        headerStyle: { backgroundColor: colors.cream },
        headerShadowVisible: false,
        headerTintColor: colors.ink,
        headerTitleStyle: { fontFamily: fonts.serif, fontSize: 26 },
        headerTitleAlign: "left",
        sceneStyle: { backgroundColor: colors.cream },
        headerShown: false,
      }}
    >
      <Tabs.Screen
        name="(home)"
        options={{ title: "Главная", headerShown: false, tabBarIcon: icon("home", "home-outline") }}
      />
      <Tabs.Screen
        name="(catalog)"
        options={{ title: "Каталог", tabBarIcon: icon("grid", "grid-outline") }}
      />
      <Tabs.Screen
        name="(favorites)"
        options={{
          title: "Избранное",
          // The staff shop at the till, not here (lib/shopping.ts).
          href: isStaff(user?.role) ? null : undefined,
          tabBarIcon: icon("heart", "heart-outline"),
          tabBarBadge: favorites.ids.length || undefined,
        }}
      />
      <Tabs.Screen
        name="(cart)"
        options={{
          title: "Корзина",
          href: isStaff(user?.role) ? null : undefined,
          tabBarIcon: icon("bag", "bag-outline"),
          tabBarBadge: count ? (count > 99 ? "99+" : count) : undefined,
          tabBarButtonTestID: "tab-cart",
        }}
      />
      <Tabs.Screen
        name="(scan)"
        options={{
          title: "Скан",
          // Staff only, as «Админка»: one tap opens the camera.
          href: isStaff(user?.role) ? undefined : null,
          tabBarIcon: icon("barcode", "barcode-outline"),
          tabBarButtonTestID: "tab-scan",
        }}
      />
      <Tabs.Screen
        name="(admin)"
        options={{
          title: "Админка",
          // Staff only: owner, cashier, warehouse (lib/staff.ts).
          href: isStaff(user?.role) ? undefined : null,
          tabBarIcon: icon("briefcase", "briefcase-outline"),
          tabBarButtonTestID: "tab-admin",
        }}
      />
      <Tabs.Screen
        name="(account)"
        options={{ title: "Профиль", tabBarIcon: icon("person", "person-outline") }}
      />
    </Tabs>
  );
}
