import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import type { ReactNode } from "react";
import {
  Alert,
  Linking,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useTabBarInset } from "@/components/tab-stack";
import { CurrencySwitch } from "@/components/currency-switch";
import { Button, Card, Divider, Eyebrow, MenuRow, Muted, Title, Txt } from "@/components/ui";
import { errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { openPage } from "@/lib/browser";
import {
  biometricName,
  disableBiometricLogin,
  enableBiometricLogin,
  useBiometricLogin,
} from "@/lib/biometrics";
import { CONTACTS_URL, PRIVACY_URL } from "@/lib/config";
import { CONTACTS } from "@/lib/contacts";
import { useCurrency } from "@/lib/currency";
import { ROLE_LABELS, longDate, tenge } from "@/lib/format";
import { useGuestOrders } from "@/lib/guest-orders";
import { usePushStatus } from "@/lib/notifications";
import { useApi, usePullToRefresh } from "@/lib/queries";
import type { PricingRules, User } from "@/lib/types";
import { colors, fonts, radius } from "@/theme";

export default function AccountScreen() {
  const tabInset = useTabBarInset();
  const { user, logout, reload } = useAuth();
  const guestOrders = useGuestOrders();
  const { rate } = useCurrency();
  const pull = usePullToRefresh(reload);

  const confirmLogout = () => {
    if (Platform.OS === "web") {
      void logout();
      return;
    }
    Alert.alert("Выйти из аккаунта?", undefined, [
      { text: "Отмена", style: "cancel" },
      { text: "Выйти", style: "destructive", onPress: () => void logout() },
    ]);
  };

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, paddingBottom: 16 + tabInset, gap: 16 }}
      scrollIndicatorInsets={{ bottom: tabInset }}
      refreshControl={
        user ? (
          <RefreshControl
            refreshing={pull.refreshing}
            onRefresh={pull.onRefresh}
            tintColor={colors.gold}
          />
        ) : undefined
      }
    >
      {user ? <StatusCard user={user} /> : <GuestCard />}

      {/* Under the status: how prices are shown is the first thing a buyer may want to change. */}
      {!!rate && (
        <Card style={styles.currency}>
          <View style={{ flex: 1 }}>
            <Txt style={{ fontFamily: fonts.sansSemi }}>Валюта цен</Txt>
            <Muted style={{ fontSize: 12 }}>
              Оплата всегда в тенге · 1 $ = {Number(rate.toFixed(2))} ₸
            </Muted>
          </View>
          <CurrencySwitch />
        </Card>
      )}

      {/* A guest's orders placed without an account, kept on this phone. */}
      {!user && guestOrders.length > 0 && (
        <MenuGroup title="Покупки">
          <MenuRow
            icon="receipt-outline"
            title="Мои заказы"
            subtitle={`Без регистрации: ${guestOrders.length}`}
            onPress={() => router.push("/orders")}
            testID="menu-orders"
          />
        </MenuGroup>
      )}

      {user && (
        <MenuGroup title="Покупки">
          <MenuRow
            icon="receipt-outline"
            title="Мои заказы"
            onPress={() => router.push("/orders")}
            testID="menu-orders"
          />
          {(user.role === "retail" || user.role === "wholesale") && (
            <>
              <Divider style={{ marginLeft: 50 }} />
              <MenuRow
                icon="briefcase-outline"
                title={user.role === "retail" ? "Оптовые цены" : "Крупный опт"}
                subtitle={user.wholesale_requested ? "Заявка отправлена" : "Оставить заявку"}
                onPress={() => router.push("/wholesale")}
              />
            </>
          )}
        </MenuGroup>
      )}

      {user && (
        <MenuGroup title="Аккаунт">
          <MenuRow
            icon="person-circle-outline"
            title="Личные данные"
            subtitle={
              [user.full_name, user.phone].filter(Boolean).join(" · ") || "Имя, телефон, компания"
            }
            onPress={() => router.push("/profile")}
          />
          <Divider style={{ marginLeft: 50 }} />
          <MenuRow
            icon="key-outline"
            title="Сменить пароль"
            onPress={() => router.push("/change-password")}
          />
          {/* Each draws its own divider above it, and nothing when the phone can't. */}
          <PushRow />
          <BiometricRow email={user.email} />
        </MenuGroup>
      )}

      {/* The brands are on the home screen and in the catalog, so the profile doesn't list them. */}
      <MenuGroup title="Помощь">
        <MenuRow
          icon="help-circle-outline"
          title="Помощь и контакты"
          subtitle="Заказ, оплата, доставка · 10:00–22:00"
          onPress={() => void openPage(CONTACTS_URL)}
        />
        {CONTACTS.map((c) => (
          <View key={c.kind}>
            <Divider style={{ marginLeft: 50 }} />
            <MenuRow
              icon={
                c.kind === "whatsapp"
                  ? "logo-whatsapp"
                  : c.kind === "telegram"
                    ? "paper-plane-outline"
                    : "logo-instagram"
              }
              title={c.title}
              subtitle={c.label}
              onPress={() => Linking.openURL(c.href)}
            />
          </View>
        ))}
        <Divider style={{ marginLeft: 50 }} />
        <MenuRow
          icon="shield-checkmark-outline"
          title="Политика конфиденциальности"
          onPress={() => void openPage(PRIVACY_URL)}
        />
      </MenuGroup>

      {user && (
        <Card style={styles.menu}>
          <MenuRow
            icon="log-out-outline"
            title="Выйти"
            danger
            onPress={confirmLogout}
            testID="logout"
          />
          <Divider style={{ marginLeft: 50 }} />
          <MenuRow
            icon="trash-outline"
            title="Удалить аккаунт"
            danger
            onPress={() => router.push("/delete-account")}
            testID="menu-delete-account"
          />
        </Card>
      )}
    </ScrollView>
  );
}

/** A card of menu rows under a small caption in capitals («Покупки», «Аккаунт», «Помощь»). */
function MenuGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <Eyebrow accessibilityRole="header" style={styles.groupTitle}>
        {title}
      </Eyebrow>
      <Card style={styles.menu}>{children}</Card>
    </View>
  );
}

function GuestCard() {
  return (
    <Card style={{ gap: 12, padding: 20 }}>
      <View style={styles.avatar}>
        <Ionicons name="person-outline" size={26} color={colors.gold} />
      </View>
      <Title>Войдите в аккаунт</Title>
      <Muted>
        Чтобы заказы сохранялись в кабинете, приходили уведомления о статусе и открылись оптовые
        цены для магазина или салона.
      </Muted>
      <Button title="Войти" onPress={() => router.push("/login")} testID="account-login" />
      <Button kind="outline" title="Зарегистрироваться" onPress={() => router.push("/register")} />
    </Card>
  );
}

function StatusCard({ user }: { user: User }) {
  const { data: rules } = useApi<PricingRules>("/pricing/rules");
  const isWholesale = user.role === "wholesale" || user.role === "bulk_wholesale";
  const thresholds =
    rules &&
    (rules.mode === "order_total"
      ? !!(rules.wholesale_min_order_amount || rules.bulk_min_order_amount)
      : (rules.wholesale_min_item_qty ?? 1) > 1 || (rules.bulk_min_item_qty ?? 1) > 1);

  return (
    <Card style={{ gap: 4, padding: 20 }}>
      <Eyebrow>Ваш статус</Eyebrow>
      <Title style={{ fontSize: 28, lineHeight: 35 }} testID="account-role">
        {ROLE_LABELS[user.role]}
      </Title>
      <Muted style={{ fontSize: 13 }}>
        {user.email} · с {longDate(user.created_at)}
      </Muted>
      {isWholesale && rules && (
        <View style={styles.terms}>
          <Txt style={{ fontFamily: fonts.sansSemi, fontSize: 14 }}>Ваши условия</Txt>
          {!thresholds ? (
            <Muted style={{ fontSize: 13 }}>
              {user.role === "bulk_wholesale" ? "Цены крупного опта" : "Оптовые цены"} действуют на
              любой заказ.
            </Muted>
          ) : rules.mode === "order_total" ? (
            <>
              <Muted style={{ fontSize: 13 }}>
                Оптовые цены — при заказе от {tenge(rules.wholesale_min_order_amount)}
              </Muted>
              {rules.bulk_min_order_amount !== null && (
                <Muted style={{ fontSize: 13 }}>
                  Цены крупного опта — при заказе от {tenge(rules.bulk_min_order_amount)}
                </Muted>
              )}
              <Muted style={{ fontSize: 13 }}>
                Ниже порога заказ считается по розничным ценам.
              </Muted>
            </>
          ) : (
            <>
              <Muted style={{ fontSize: 13 }}>
                Оптовые цены — от {rules.wholesale_min_item_qty} шт. одной позиции
              </Muted>
              {rules.bulk_min_item_qty !== null && (
                <Muted style={{ fontSize: 13 }}>
                  Крупный опт — от {rules.bulk_min_item_qty} шт. одной позиции
                </Muted>
              )}
              <Muted style={{ fontSize: 13 }}>
                Ниже порога заказ считается по розничным ценам.
              </Muted>
            </>
          )}
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  menu: { padding: 0, overflow: "hidden" },
  group: { gap: 8 },
  // In line with the rows' text, not the card's edge.
  groupTitle: { paddingHorizontal: 4 },
  currency: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  terms: {
    marginTop: 12,
    backgroundColor: colors.cream,
    borderRadius: radius.md,
    padding: 12,
    gap: 4,
  },
});

/** «Уведомления о заказах»: turn on, or send to the phone's settings after a «no». */
/** «Вход по Face ID» (or the fingerprint): on and off for this phone (lib/biometrics.ts). */
function BiometricRow({ email }: { email: string }) {
  const { kind, savedEmail, refresh } = useBiometricLogin();
  if (!kind) return null;
  const name = biometricName(kind);
  const on = savedEmail === email;
  const toggle = async () => {
    if (!on) {
      try {
        await enableBiometricLogin(email);
      } catch (err) {
        Alert.alert("Не получилось включить", errorText(err));
      }
      await refresh();
      return;
    }
    Alert.alert(`Выключить вход по ${name}?`, "Входить можно будет только по паролю.", [
      { text: "Отмена", style: "cancel" },
      {
        text: "Выключить",
        style: "destructive",
        onPress: () => void disableBiometricLogin().then(refresh),
      },
    ]);
  };
  return (
    <>
      <Divider style={{ marginLeft: 50 }} />
      <MenuRow
        testID="menu-biometric"
        icon={kind === "face" ? "scan-outline" : "finger-print-outline"}
        title={`Вход по ${name}`}
        subtitle={
          on ? "Включён: входите без пароля" : "Выключен: нажмите, чтобы входить без пароля"
        }
        onPress={() => void toggle()}
      />
    </>
  );
}

function PushRow() {
  const { status, notConnected, enable, openSettings } = usePushStatus();
  if (status === null || status === "unsupported") return null;
  const subtitle = notConnected
    ? "Не подключены: телефон не получил адрес для уведомлений. Нажмите, чтобы попробовать ещё раз"
    : status === "granted"
      ? "Включены: статус заказа придёт на телефон"
      : status === "denied"
        ? "Выключены в настройках телефона"
        : "Сообщать, когда заказ примут, отправят и доставят";
  return (
    <>
      <Divider style={{ marginLeft: 50 }} />
      <MenuRow
        testID="menu-push"
        icon={status === "granted" && !notConnected ? "notifications" : "notifications-outline"}
        title="Уведомления о заказах"
        subtitle={subtitle}
        onPress={() => (status === "denied" ? openSettings() : void enable())}
      />
    </>
  );
}
