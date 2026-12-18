import { AdminScreen } from "@/components/admin/kit";
import { Pricing, SettingsPage } from "@/components/admin/settings-parts";

/** «Распивы» (saves at once) and «Цены и скидки» (thresholds, the till's discount). */
export default function PricingSettingsScreen() {
  return (
    <AdminScreen title="Цены и распивы" area={null}>
      <SettingsPage>
        <Pricing />
      </SettingsPage>
    </AdminScreen>
  );
}
