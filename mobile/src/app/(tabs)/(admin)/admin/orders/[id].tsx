import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { AdminScreen, Block, KV, Pill, confirm } from "@/components/admin/kit";
import {
  ContactsPanel,
  EditItemsPanel,
  PaymentPanel,
  PickingPanel,
  ReturnPanel,
} from "@/components/admin/order-panels";
import { ScanButton, useScanCamera } from "@/components/admin/scan";
import { StatusBadge } from "@/components/shop";
import { Button, Divider, ErrorState, Field, Loader, Muted, Notice, Txt } from "@/components/ui";
import type { AdminOrder, TakenVia } from "@/lib/admin-types";
import { api, errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { XLSX, saveAndShare } from "@/lib/files";
import {
  PAYMENT_LABELS,
  ROLE_LABELS,
  STATUS_LABELS,
  dateTime,
  itemLabel,
  percentOff,
  tenge,
  TAKEN_VIA_LABELS as TAKEN_VIA_TAGS,
} from "@/lib/format";
import { customerChat, orderMessages, phoneDigits } from "@/lib/order-messages";
import { useApi } from "@/lib/queries";
import { may } from "@/lib/staff";
import type { OrderStatus } from "@/lib/types";
import { colors, fonts } from "@/theme";

// Where a manager took an order (mirrors the site's TAKEN_VIA_LABELS).
const TAKEN_VIA_LABELS: Record<TakenVia, string> = {
  whatsapp: "в WhatsApp",
  instagram: "в Instagram",
  phone: "по телефону",
  other: "менеджером",
};

// Mirrors backend TRANSITIONS (app/services/orders.py), as on the website.
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  new: ["processing", "shipped", "cancelled"],
  processing: ["new", "shipped", "cancelled"],
  shipped: ["processing", "delivered", "cancelled"],
  delivered: [],
  cancelled: [],
};
// The order of the statuses on an order's way, to word a move back or past a step.
const WAY: OrderStatus[] = ["new", "processing", "shipped", "delivered"];
// The usual next step of an open order: the one main button. The other moves are under «Ещё».
const FORWARD: Partial<Record<OrderStatus, OrderStatus>> = {
  new: "processing",
  processing: "shipped",
  shipped: "delivered",
};

export default function AdminOrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <AdminScreen title={`Заказ № ${id}`} area="orders">
      <OrderAdmin id={Number(id)} />
    </AdminScreen>
  );
}

/**
 * Stock goes below zero when customers ordered more than is on the shelf: −1 means one unit is
 * already promised and has to come from the supplier. Say that instead of a bare «-1».
 */
function stockLine(stock: number): string {
  if (stock >= 0) return `На складе сейчас: ${stock}`;
  return `На складе не хватает ${-stock} шт.`;
}

function OrderAdmin({ id }: { id: number }) {
  const queryClient = useQueryClient();
  const order = useApi<AdminOrder>(`/admin/orders/${id}`);
  const [note, setNote] = useState<string | null>(null);
  // Where the result shows: under the status buttons, or by «Отмена и возврат» at the bottom.
  const [msg, setMsg] = useState<{ ok: boolean; text: string; bottom?: boolean } | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"edit" | "return" | "pick" | "contacts" | null>(null);
  const camera = useScanCamera();
  const role = useAuth().user?.role;
  // Money (payments, returns) is the till's: the owner and the cashiers, as on the server.
  const till = may(role, "till");

  if (order.error && !order.data) {
    return <ErrorState message={order.error.message} onRetry={() => void order.refetch()} />;
  }
  if (!order.data) return <Loader />;
  const o = order.data;

  const refresh = (updated?: AdminOrder) => {
    if (updated) queryClient.setQueryData([`/admin/orders/${id}`, null], updated);
    else void order.refetch();
    void queryClient.invalidateQueries({ queryKey: ["/admin/orders"] });
    void queryClient.invalidateQueries({ queryKey: ["/admin/stats"] });
  };
  const patch = async (body: Record<string, unknown>, okText: string, bottom = false) => {
    setBusy(true);
    setMsg(null);
    try {
      refresh(await api<AdminOrder>(`/admin/orders/${id}`, { method: "PATCH", body }));
      setMsg({ ok: true, text: okText, bottom });
    } catch (err) {
      setMsg({ ok: false, text: errorText(err), bottom });
    } finally {
      setBusy(false);
    }
  };
  const changeStatus = async (s: OrderStatus) => {
    if (
      s === "cancelled" &&
      !(await confirm("Отменить заказ?", "Товары вернутся на склад.", "Отменить"))
    ) {
      return;
    }
    // «Доставлен» is final: the server never moves an order out of it.
    if (
      s === "delivered" &&
      !(await confirm(
        "Отметить доставленным?",
        "Это нельзя отменить: статус больше не изменится, останутся только возвраты.",
        "Доставлен",
      ))
    ) {
      return;
    }
    await patch(
      { status: s },
      s === "cancelled" ? "Заказ отменён" : `Статус: ${STATUS_LABELS[s]}`,
      s === "cancelled",
    );
  };
  const panelDone =
    (text: string, bottom = false) =>
    (updated: AdminOrder) => {
      setPanel(null);
      refresh(updated);
      setMsg({ ok: true, text, bottom });
    };

  const isStore = o.channel === "store";
  const open = o.status === "new" || o.status === "processing";
  const canPick = !isStore && open;
  const canReturn = till && o.status === "delivered" && !o.fully_returned;
  const backordered = open && o.items.some((i) => (i.backordered ?? 0) > 0 && i.quantity > 0);
  const forward = FORWARD[o.status];
  const canCancel = NEXT[o.status].includes("cancelled");
  // The rarer moves: back a step, or past one (new → shipped).
  const otherMoves = NEXT[o.status].filter((s) => s !== forward && s !== "cancelled");
  const notice = (bottom: boolean) =>
    msg && !!msg.bottom === bottom ? (
      <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>
    ) : null;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={order.isRefetching}
            onRefresh={() => void order.refetch()}
            tintColor={colors.gold}
          />
        }
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <StatusBadge status={o.status} />
          <Pill
            tone={isStore ? "gold" : "muted"}
            label={`${isStore ? "Магазин" : o.taken_via ? TAKEN_VIA_TAGS[o.taken_via] : "Сайт"}${o.payment_method ? ` · ${PAYMENT_LABELS[o.payment_method]}` : ""}`}
          />
          {o.fully_returned && <Pill tone="danger" label="Возвращён полностью" />}
          <Muted style={{ fontSize: 12, marginLeft: "auto" }}>{dateTime(o.created_at)}</Muted>
        </View>
        <Txt style={{ fontFamily: fonts.sansBold, fontSize: 28 }} testID="admin-order-total">
          {tenge(o.net_total)}
        </Txt>

        {/* Orders usually start with reaching the customer: WhatsApp and a call by the sum. */}
        <ReachCustomer order={o} />

        <Block title={isStore && o.status === "delivered" ? "Товар выдан" : "Статус"}>
          {forward || canPick ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {forward && (
                <Button
                  title={`Дальше: «${STATUS_LABELS[forward]}»`}
                  disabled={busy}
                  testID={`status-${forward}`}
                  onPress={() => void changeStatus(forward)}
                  style={{ flexGrow: 1 }}
                />
              )}
              {canPick && (
                <Button
                  kind="outline"
                  icon="scan-outline"
                  title="Собрать заказ"
                  onPress={() => setPanel("pick")}
                  style={{ flexGrow: 1 }}
                />
              )}
            </View>
          ) : (
            NEXT[o.status].length === 0 && <Muted>Заказ в финальном статусе.</Muted>
          )}
          <Button
            small
            kind="ghost"
            icon={more ? "chevron-up" : "chevron-down"}
            title={more ? "Скрыть" : "Ещё"}
            testID="order-more"
            onPress={() => setMore(!more)}
            style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
          />
          {more && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {otherMoves.map((s) => (
                <Button
                  key={s}
                  small
                  kind="outline"
                  title={`${WAY.indexOf(s) < WAY.indexOf(o.status) ? "Вернуть в" : "Сразу в"} «${STATUS_LABELS[s]}»`}
                  disabled={busy}
                  testID={`status-${s}`}
                  onPress={() => void changeStatus(s)}
                />
              ))}
              {open && !o.paid_at && (
                <Button
                  small
                  kind="outline"
                  title="Изменить состав"
                  onPress={() => setPanel("edit")}
                />
              )}
              {open && !!o.paid_at && (
                <Muted style={{ fontSize: 12 }}>
                  Заказ оплачен — состав не меняется, пока владелец не снимет отметку об оплате.
                </Muted>
              )}
              <Button
                small
                kind="outline"
                icon="share-outline"
                title="Накладная Excel"
                onPress={() =>
                  void saveAndShare(
                    `/admin/orders/${o.id}/invoice.xlsx`,
                    `nakladnaya_${o.id}.xlsx`,
                    XLSX,
                  ).catch((err: unknown) => setMsg({ ok: false, text: errorText(err) }))
                }
              />
            </View>
          )}
        </Block>

        {notice(false)}

        {panel === "pick" && (
          <PickingPanel
            order={o}
            canShip={NEXT[o.status].includes("shipped")}
            onShip={() => {
              setPanel(null);
              void patch({ status: "shipped" }, "Заказ собран. Статус: Отправлен");
            }}
            onClose={() => setPanel(null)}
            camera={camera}
          />
        )}
        {panel === "edit" && !o.paid_at && (
          <EditItemsPanel
            order={o}
            onDone={panelDone("Состав заказа изменён")}
            onClose={() => setPanel(null)}
          />
        )}

        {backordered && (
          <Notice tone="warn">
            Часть товара под заказ: при оформлении её не было на складе. Закажите у поставщика и
            проведите приёмку, или уберите недостающее: «Ещё» → «Изменить состав».
          </Notice>
        )}

        <Block title="Состав">
          {o.items.map((i, n) => {
            const stock = i.variant_id !== null ? o.variant_stock[i.variant_id] : undefined;
            return (
              <View key={i.id} style={{ gap: 2 }}>
                {n > 0 && <Divider style={{ marginBottom: 8 }} />}
                <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>
                  {i.brand_name}{" "}
                  {itemLabel(i.product_name, i.volume_ml, i.is_tester, i.option, i.is_decant)}
                </Txt>
                <KV
                  label={`${tenge(i.price_applied)} × ${i.quantity}${
                    i.quantity !== i.original_quantity ? ` (было ${i.original_quantity})` : ""
                  }`}
                  value={tenge(i.line_total)}
                  strong
                />
                {(i.promotion_title || i.discount_percent > 0) && (
                  <Txt style={{ fontSize: 12, color: colors.gold }}>
                    {i.promotion_title
                      ? `Акция «${i.promotion_title}»`
                      : `Скидка ${percentOff(i.discount_percent)}`}
                  </Txt>
                )}
                {(i.backordered ?? 0) > 0 && open && (
                  <Txt style={{ fontSize: 12, color: colors.warn }}>
                    Под заказ: {i.backordered} шт.
                  </Txt>
                )}
                {i.returned_quantity > 0 && (
                  <Muted style={{ fontSize: 12 }}>Возвращено: {i.returned_quantity} шт.</Muted>
                )}
                {stock !== undefined && <Muted style={{ fontSize: 12 }}>{stockLine(stock)}</Muted>}
              </View>
            );
          })}
          <Divider />
          {o.discount_total > 0 && (
            <KV label="Скидка" value={`−${tenge(o.discount_total)}`} color={colors.ok} />
          )}
          {o.returned_amount > 0 && (
            <KV label="Возвращено" value={`−${tenge(o.returned_amount)}`} color={colors.danger} />
          )}
          <KV label="Итого" value={tenge(o.net_total)} strong />
        </Block>

        {!isStore && (
          <PaymentPanel
            order={o}
            till={till}
            owner={role === "admin"}
            onDone={(updated, text) => {
              refresh(updated);
              setMsg({ ok: true, text });
            }}
            onStale={(text) => {
              refresh();
              setMsg({ ok: true, text: `Заказ обновлён: ${text}` });
            }}
          />
        )}

        {o.returns.length > 0 && (
          <Block title="Возвраты">
            {o.returns.map((r) => (
              <View key={r.id} style={{ gap: 2 }}>
                <KV label={dateTime(r.created_at)} value={`−${tenge(r.refund_amount)}`} strong />
                {r.items.map((it) => (
                  <Muted key={it.order_item_id} style={{ fontSize: 12 }}>
                    {it.product_label} × {it.quantity} · {it.restock ? "на склад" : "списано"}
                  </Muted>
                ))}
                {r.reason && <Muted style={{ fontSize: 12 }}>Причина: {r.reason}</Muted>}
              </View>
            ))}
          </Block>
        )}

        <Block title="Покупатель">
          {o.contact_name || o.contact_phone || o.contact_email ? (
            <>
              {o.contact_name && <Txt style={{ fontFamily: fonts.sansSemi }}>{o.contact_name}</Txt>}
              {o.contact_phone && <Txt>{o.contact_phone}</Txt>}
              {o.contact_email && <Txt>{o.contact_email}</Txt>}
            </>
          ) : (
            <Muted>Анонимный покупатель</Muted>
          )}
          {o.channel === "online" && !o.user_email && (
            <Muted style={{ fontSize: 12 }}>Без регистрации · розничные цены</Muted>
          )}
          {o.user_email && (
            <>
              <Muted style={{ fontSize: 12 }}>
                Аккаунт: {o.user_email} · {ROLE_LABELS[o.customer_role]} на момент заказа
              </Muted>
              <Button
                small
                kind="ghost"
                title="Открыть пользователя"
                style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
                onPress={() =>
                  router.push({ pathname: "/admin/users", params: { q: o.user_email ?? "" } })
                }
              />
            </>
          )}
          {o.status !== "cancelled" && panel !== "contacts" && (
            <Button
              small
              kind="ghost"
              icon="create-outline"
              title={!isStore && open ? "Изменить имя, телефон и адрес" : "Изменить имя и телефон"}
              style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
              onPress={() => setPanel("contacts")}
            />
          )}
        </Block>
        {panel === "contacts" && (
          <ContactsPanel
            order={o}
            onDone={panelDone("Данные покупателя сохранены")}
            onClose={() => setPanel(null)}
          />
        )}

        <Block title={isStore ? "Продажа" : "Доставка"}>
          {isStore ? (
            <>
              <Txt>Продано в магазине</Txt>
              {o.created_by_email && (
                <Muted style={{ fontSize: 13 }}>Провёл: {o.created_by_email}</Muted>
              )}
              {o.fiscal_receipt && (
                <Muted style={{ fontSize: 13 }}>Фискальный чек № {o.fiscal_receipt}</Muted>
              )}
            </>
          ) : (
            <Txt>{[o.delivery_city, o.delivery_address].filter(Boolean).join(", ")}</Txt>
          )}
          {o.taken_via && (
            <Muted style={{ fontSize: 13 }}>
              Принят: {TAKEN_VIA_LABELS[o.taken_via]}
              {o.created_by_email ? ` · оформил ${o.created_by_email}` : ""}
            </Muted>
          )}
          {o.comment && <Muted style={{ fontSize: 13 }}>Комментарий: «{o.comment}»</Muted>}
          <Muted style={{ fontSize: 12 }}>
            Создан {dateTime(o.created_at)} · обновлён {dateTime(o.updated_at)}
          </Muted>
        </Block>

        <Block title="История">
          {[...o.events].reverse().map((e, n) => (
            <View key={n}>
              <Txt style={{ fontSize: 14 }}>{e.message}</Txt>
              <Muted style={{ fontSize: 12 }}>{dateTime(e.created_at)}</Muted>
            </View>
          ))}
        </Block>

        <Block title="Заметка менеджера">
          <Field
            label="Видна только сотрудникам"
            multiline
            value={note ?? o.admin_note ?? ""}
            onChangeText={setNote}
          />
          <Button
            small
            kind="outline"
            title="Сохранить заметку"
            disabled={busy || note === null}
            onPress={() => {
              void patch({ admin_note: note?.trim() || null }, "Заметка сохранена").then(() =>
                setNote(null),
              );
            }}
            style={{ alignSelf: "flex-start" }}
          />
        </Block>

        {/* What can't be taken back stands apart, at the bottom, in red, and asks first. */}
        {(canCancel || canReturn || msg?.bottom) && (
          <Block title="Отмена и возврат">
            {notice(true)}
            {(canCancel || canReturn) && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {canCancel && (
                  <Button
                    small
                    kind="danger"
                    title="Отменить заказ"
                    disabled={busy}
                    testID="status-cancelled"
                    onPress={() => void changeStatus("cancelled")}
                  />
                )}
                {canReturn && panel !== "return" && (
                  <Button
                    small
                    kind="danger"
                    title="Оформить возврат"
                    onPress={() => setPanel("return")}
                  />
                )}
              </View>
            )}
          </Block>
        )}
        {panel === "return" && (
          <ReturnPanel
            order={o}
            onDone={panelDone("Возврат оформлен", true)}
            onClose={() => setPanel(null)}
          />
        )}
      </ScrollView>
      {panel === "pick" && <ScanButton camera={camera} />}
    </View>
  );
}

/** WhatsApp with a ready message for the order's moment, or a call: orders are agreed there. */
function ReachCustomer({ order }: { order: AdminOrder }) {
  const [open, setOpen] = useState(false);
  const digits = phoneDigits(order.contact_phone);
  if (!digits) return null;
  return (
    <View style={{ gap: 8, marginTop: 6 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Button
          small
          icon="logo-whatsapp"
          title="WhatsApp"
          onPress={() => setOpen(!open)}
          style={{ backgroundColor: "#0f7b3f", flex: 1 }}
          testID="order-whatsapp"
        />
        <Button
          small
          kind="outline"
          icon="call-outline"
          title="Позвонить"
          onPress={() => void Linking.openURL(`tel:+${digits}`)}
          style={{ flex: 1 }}
        />
      </View>
      {open &&
        orderMessages(order).map((m) => (
          <Pressable
            key={m.label}
            accessibilityRole="link"
            onPress={() => void Linking.openURL(customerChat(digits, m.text))}
            style={({ pressed }) => [
              {
                borderWidth: 1,
                borderColor: colors.line,
                borderRadius: 10,
                padding: 10,
                gap: 2,
                backgroundColor: colors.white,
              },
              pressed && { opacity: 0.8 },
            ]}
          >
            <Txt style={{ fontFamily: fonts.sansSemi }}>{m.label}</Txt>
            <Muted style={{ fontSize: 12 }} numberOfLines={2}>
              {m.text}
            </Muted>
          </Pressable>
        ))}
    </View>
  );
}
