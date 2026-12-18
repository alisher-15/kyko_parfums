import { router } from "expo-router";
import { ScrollView, StyleSheet } from "react-native";
import { AdminScreen } from "@/components/admin/kit";
import { Card, Divider, MenuRow } from "@/components/ui";
import type { PricingSettings, RateInfo, TelegramState } from "@/lib/admin-types";
import { plural } from "@/lib/format";
import { useApi } from "@/lib/queries";

const rateFormat = new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * «Настройки»: one short list, each section on its own screen with its own «Сохранить». The
 * subtitles read what the sections' screens read (the same queries, so those open filled).
 */
export default function SettingsScreen() {
  return (
    <AdminScreen title="Настройки" area={null}>
      <SettingsList />
    </AdminScreen>
  );
}

function SettingsList() {
  const pricing = useApi<PricingSettings>("/admin/settings/pricing");
  const rate = useApi<RateInfo>("/admin/currency");
  const telegram = useApi<TelegramState>("/admin/telegram");

  const p = pricing.data;
  const pricingHint = p
    ? `Распивы ${p.show_decants === false ? "скрыты" : "показаны"} · скидка на кассе до ${p.max_store_discount_percent}%`
    : "Распивы, скидка на кассе, оптовые пороги";
  const r = rate.data;
  const rateHint = r
    ? r.effective_rate !== null
      ? `1 $ = ${rateFormat.format(r.effective_rate)} ₸`
      : "Курс не задан"
    : "Цены в долларах для покупателей";
  const t = telegram.data;
  const telegramHint = t
    ? !t.enabled
      ? "Бот не подключён"
      : t.error
        ? "Telegram не отвечает"
        : t.recipients.length
          ? `${t.recipients.length} ${plural(t.recipients.length, "получатель", "получателя", "получателей")}`
          : "Никто не получает уведомления"
    : "Сообщения о новых заказах";

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
      <Card style={styles.menu}>
        <MenuRow
          icon="pricetags-outline"
          title="Цены и распивы"
          subtitle={pricingHint}
          onPress={() => router.push("/admin/settings/pricing")}
          testID="settings-pricing"
        />
        <Divider style={{ marginLeft: 50 }} />
        <MenuRow
          icon="cash-outline"
          title="Курс доллара"
          subtitle={rateHint}
          onPress={() => router.push("/admin/settings/rate")}
          testID="settings-rate"
        />
        <Divider style={{ marginLeft: 50 }} />
        <MenuRow
          icon="paper-plane-outline"
          title="Уведомления в Telegram"
          subtitle={telegramHint}
          onPress={() => router.push("/admin/settings/telegram")}
          testID="settings-telegram"
        />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  menu: { padding: 0, overflow: "hidden" },
});
