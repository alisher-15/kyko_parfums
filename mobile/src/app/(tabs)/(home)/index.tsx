import { useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { useIsFocused } from "expo-router";
import { setStatusBarStyle } from "expo-status-bar";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CurrencySwitch } from "@/components/currency-switch";
import {
  BrandsLine,
  Budget,
  Choice,
  Consult,
  Decants,
  Hits,
  Recent,
  StartGrid,
  Testers,
  TestersAndDecants,
  TrustRow,
} from "@/components/home";
import { Stage } from "@/components/jewel";
import { PromotionRail } from "@/components/shop";
import { useTabBarInset } from "@/components/tab-stack";
import { useHomeBlocks, type HomeBlock } from "@/lib/home-blocks";
import { homePlan } from "@/lib/home-model";
import { useApi } from "@/lib/queries";
import { splashContentReady } from "@/lib/splash";
import { Button, Notice } from "@/components/ui";
import type { Brand, Page, ProductListItem, PromotionPublic } from "@/lib/types";
import { colors } from "@/theme";

// The home screen, as the website's (frontend/src/app/page.tsx), set in a jewel box: the compact
// velvet stage with the logo, the currency and the search stays pinned at the top, and the
// blocks of components/home.tsx scroll under it in the order the owner set in «Главная страница»
// (GET /api/home; the default order until it answers, and when it can't be read), «Тестеры» and
// «Распивы» drawn as one row with a switch when both are shown. Pulling down to refresh shows the
// spinner under the stage.

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const tabInset = useTabBarInset();
  const promotions = useApi<PromotionPublic[]>("/promotions");
  const brands = useApi<Brand[]>("/brands");
  // The same request as «Хиты продаж» (one cached answer). When neither it nor the brands came,
  // the shop is out of reach (no connection, a restart): say so, or the screen just looks empty.
  const hits = useApi<Page<ProductListItem>>("/products", { sort: "popular", page_size: 12 });
  const offline = !hits.data && hits.isError && !brands.data && brands.isError;
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const focused = useIsFocused();
  const bannersSettled = promotions.isSuccess || promotions.isError;
  const blocks = useHomeBlocks();

  // The splash stays until the banners are here (lib/splash.ts); the blocks are drawn at once in
  // the default order and moved into the owner's when /home answers, so it needn't wait for that.
  useEffect(() => {
    if (bannersSettled) splashContentReady();
  }, [bannersSettled]);

  // Light status bar text over the velvet stage, dark again on the other screens.
  useEffect(() => {
    if (focused) setStatusBarStyle("light");
    return () => setStatusBarStyle("dark");
  }, [focused]);

  // Every block reloads: they all read /products, /promotions, /brands or /categories; and
  // /home, the blocks' order.
  const refresh = async () => {
    setRefreshing(true);
    await queryClient.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" &&
        /^\/(products|promotions|brands|categories|home)/.test(q.queryKey[0]),
    });
    setRefreshing(false);
  };

  const block = ({ key, title, subtitle }: HomeBlock): ReactNode => {
    const heading = { title, subtitle };
    switch (key) {
      case "promotions":
        return promotions.data?.length ? (
          <View style={{ marginTop: 24 }}>
            <PromotionRail promotions={promotions.data} />
          </View>
        ) : null;
      case "trust":
        return <TrustRow />;
      case "start":
        return <StartGrid {...heading} />;
      case "hits":
        return <Hits {...heading} />;
      case "testers":
        return <Testers {...heading} />;
      case "decants":
        return <Decants {...heading} />;
      case "choice":
        return <Choice {...heading} />;
      case "budget":
        return <Budget {...heading} />;
      case "consult":
        return <Consult {...heading} />;
      case "recent":
        return <Recent {...heading} />;
      case "brands":
        return brands.data?.length ? <BrandsLine brands={brands.data} {...heading} /> : null;
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.cream }}>
      <Stage
        top={insets.top}
        header={
          <View style={styles.header}>
            <View style={styles.side} />
            <Image
              source={require("../../../../assets/images/logo-pearl-light.png")}
              accessibilityRole="header"
              accessibilityLabel="Kyko"
              style={{ width: 112, height: 30 }}
              contentFit="contain"
            />
            <View style={[styles.side, { alignItems: "flex-end" }]}>
              <CurrencySwitch tone="dark" />
            </View>
          </View>
        }
      />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 40 + tabInset }}
        scrollIndicatorInsets={{ bottom: tabInset }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.gold} />
        }
      >
        {offline && (
          <View style={styles.offline} testID="home-offline">
            <Notice tone="error">{hits.error?.message ?? "Нет связи с магазином."}</Notice>
            <Button
              title="Обновить"
              icon="refresh"
              kind="outline"
              loading={refreshing}
              onPress={() => void refresh()}
            />
          </View>
        )}

        {/* The default order until /home answers, then the owner's, drawn here with the same
            keys: React moves the blocks already shown rather than mounting them again, so none
            reloads; a hidden one just goes. */}
        {homePlan(blocks).map((item) => (
          <Fragment key={item.key}>
            {item.kind === "block" ? (
              block(item.block)
            ) : (
              // «Тестеры» and «Распивы» both shown: one row with a switch (lib/home-model.ts).
              <TestersAndDecants testers={item.testers} decants={item.decants} first={item.first} />
            )}
          </Fragment>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 4,
  },
  side: { width: 88 },
  offline: { marginHorizontal: 16, marginTop: 24, gap: 10 },
});
