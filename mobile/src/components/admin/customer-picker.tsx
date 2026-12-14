import { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { Block, Pill, SearchBox } from "@/components/admin/kit";
import { Button, Muted, Txt } from "@/components/ui";
import type { AdminUser } from "@/lib/admin-types";
import { ROLE_LABELS } from "@/lib/format";
import { useApi } from "@/lib/queries";
import { isStaff } from "@/lib/staff";
import type { Page } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

/**
 * A customer for a till receipt or a new order, searched by phone, email, name or company (the
 * site's CustomerPicker): a wholesale customer gets their price, the order goes to their history.
 */
export function CustomerPicker({
  customer,
  onChange,
  hint = "Необязательно. Для оптового клиента подставится его цена, продажа попадёт в его историю.",
  customersOnly = false,
}: {
  customer: AdminUser | null;
  onChange: (u: AdminUser | null) => void;
  hint?: string;
  /** Leave staff accounts out (an order for a customer can't be an employee's; the API says 422). */
  customersOnly?: boolean;
}) {
  const [q, setQ] = useState("");
  // The server finds a customer from 3 characters on (a cashier gets no list of everyone).
  const { data } = useApi<Page<AdminUser>>(q.trim().length >= 3 ? "/admin/users" : null, {
    q,
    page_size: 6,
  });
  if (customer) {
    return (
      <Block
        title="Покупатель"
        right={<Button small kind="ghost" title="Убрать" onPress={() => onChange(null)} />}
      >
        <Txt style={{ fontFamily: fonts.sansSemi }}>{customer.full_name ?? customer.email}</Txt>
        <Muted style={{ fontSize: 12 }}>
          {customer.email}
          {customer.phone ? ` · ${customer.phone}` : ""}
        </Muted>
        <Pill tone="gold" label={ROLE_LABELS[customer.role]} />
      </Block>
    );
  }
  const found = (data?.items ?? []).filter((u) => !customersOnly || !isStaff(u.role));
  return (
    <Block title="Покупатель">
      <SearchBox value={q} onChange={setQ} placeholder="Телефон, email, имя или компания" />
      <Muted style={{ fontSize: 12 }}>{hint}</Muted>
      {q.trim().length >= 3 &&
        found.map((u) => (
          <Pressable
            key={u.id}
            accessibilityRole="button"
            onPress={() => {
              onChange(u);
              setQ("");
            }}
            style={({ pressed }) => [
              styles.userRow,
              pressed && { backgroundColor: colors.goldSoft },
            ]}
          >
            <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>{u.full_name ?? u.email}</Txt>
            <Muted style={{ fontSize: 12 }}>
              {u.email}
              {u.phone ? ` · ${u.phone}` : ""} · {ROLE_LABELS[u.role]}
            </Muted>
          </Pressable>
        ))}
    </Block>
  );
}

const styles = StyleSheet.create({
  userRow: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: 10,
    backgroundColor: colors.white,
  },
});
