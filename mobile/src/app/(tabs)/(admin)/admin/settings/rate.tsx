import { AdminScreen } from "@/components/admin/kit";
import { Rate, SettingsPage } from "@/components/admin/settings-parts";

/** The rate behind the shop's ₸ / $ switch. */
export default function RateSettingsScreen() {
  return (
    <AdminScreen title="Курс доллара" area={null}>
      <SettingsPage>
        <Rate />
      </SettingsPage>
    </AdminScreen>
  );
}
