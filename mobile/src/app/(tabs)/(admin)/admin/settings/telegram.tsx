import { AdminScreen } from "@/components/admin/kit";
import { SettingsPage, Telegram } from "@/components/admin/settings-parts";

/** Who gets a Telegram message about each new online order. */
export default function TelegramSettingsScreen() {
  return (
    <AdminScreen title="Уведомления в Telegram" area={null}>
      <SettingsPage>
        <Telegram />
      </SettingsPage>
    </AdminScreen>
  );
}
