import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Block, Toggle, moneyText, parseMoney } from "@/components/admin/kit";
import { Button, Field, Muted, Notice } from "@/components/ui";
import type { Receipt, ReceiptBrief } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useApi } from "@/lib/queries";
import { may } from "@/lib/staff";
import type { SummaryVolume } from "@/lib/summary-model";
import { colors } from "@/theme";

/**
 * Under a scan's summary: the owner changes the volume's retail price and «На сайте» in place;
 * «В чек» opens the till with this volume in the receipt, «В приёмку №N · поставщик» adds it to the
 * newest draft receipt, named on the button (or «В новую приёмку»), and opens that receipt. The site's summary has the same.
 */
export function SummaryActions({
  volume: v,
  onSaved,
}: {
  volume: SummaryVolume;
  /** The volume was saved: the summary reads the product again. */
  onSaved: () => void;
}) {
  const role = useAuth().user?.role;
  const owner = role === "admin";
  const [retail, setRetail] = useState(v.retail_price > 0 ? moneyText(v.retail_price) : "");
  const [active, setActive] = useState(v.is_active);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const price = parseMoney(retail);
  const priceChanged = retail.trim() !== "" && price !== v.retail_price;
  const dirty = priceChanged || active !== v.is_active;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await work();
    } catch (e) {
      setMsg({ ok: false, text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (priceChanged && !(price && price > 0)) throw new Error("Цена должна быть больше нуля");
      await api(`/admin/variants/${v.id}`, {
        method: "PATCH",
        body: { ...(priceChanged ? { retail_price: price } : {}), is_active: active },
      });
      setMsg({ ok: true, text: "Сохранено" });
      onSaved();
    });

  // The newest draft receipt, named on the button, is the one the line goes to (none: a new one).
  const drafts = useApi<ReceiptBrief[]>(may(role, "stock") ? "/admin/receipts" : null, {
    status: "draft",
    limit: 1,
  });
  const draft = drafts.data?.[0];
  const toReceipt = () =>
    run(async () => {
      const id = draft?.id ?? (await api<Receipt>("/admin/receipts", { body: {} })).id;
      await api<Receipt>(`/admin/receipts/${id}/lines`, {
        body: { variant_id: v.id, quantity: 1 },
      });
      router.push({ pathname: "/admin/receipts/[id]", params: { id } });
    });

  const till = may(role, "till");
  const stock = may(role, "stock");
  if (!owner && !till && !stock) return null;

  return (
    <Block title={owner ? "Быстрая правка" : undefined}>
      {owner && (
        <>
          <Field
            label="Розница, ₸"
            value={retail}
            onChangeText={setRetail}
            keyboardType="numeric"
            testID="summary-retail"
          />
          <Toggle label="Показывать на сайте" value={active} onChange={setActive} />
          {active && !(v.retail_price > 0) && !priceChanged && (
            <Muted style={{ fontSize: 12, color: colors.warn }}>
              Без розничной цены объём на сайте не покажется.
            </Muted>
          )}
          <Button
            title="Сохранить"
            loading={busy && dirty}
            disabled={!dirty || busy}
            onPress={() => void save()}
          />
        </>
      )}
      {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {till && (
          <Button
            kind="outline"
            icon="cart-outline"
            title="В чек"
            style={{ flex: 1 }}
            disabled={busy}
            onPress={() =>
              router.push({
                pathname: "/admin/pos",
                // `at`: a new tap each time, so the same volume can go to the receipt twice.
                params: { variant: String(v.id), at: String(Date.now()) },
              })
            }
          />
        )}
        {stock && (
          <Button
            kind="outline"
            icon="download-outline"
            title={
              draft
                ? `В приёмку №${draft.id}${draft.supplier ? ` · ${draft.supplier}` : ""}`
                : "В новую приёмку"
            }
            style={{ flex: 1 }}
            disabled={busy || drafts.isPending}
            onPress={() => void toReceipt()}
          />
        )}
      </View>
    </Block>
  );
}
