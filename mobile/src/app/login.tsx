import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from "react-native";
import { Button, Field, Muted, Notice, Title, Txt } from "@/components/ui";
import { errorText } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { biometricAction, useBiometricLogin } from "@/lib/biometrics";
import { afterAuth } from "@/lib/navigation";
import { colors, fonts } from "@/theme";

export default function LoginScreen() {
  const { next } = useLocalSearchParams<{ next?: string }>();
  const { login, loginWithBiometrics } = useAuth();
  const biometrics = useBiometricLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The keyboard's Go and the button can both fire: one login only, and not with empty fields.
  const sending = useRef(false);

  const submit = async () => {
    if (sending.current || !email.trim() || !password) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      afterAuth(next);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      sending.current = false;
    }
  };

  // Face ID / the fingerprint, as in Kaspi: the phone asks by itself as the screen opens (once),
  // and the button asks again.
  const biometric = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await loginWithBiometrics()) {
        afterAuth(next);
        return;
      }
    } catch (err) {
      setError(errorText(err));
      await biometrics.refresh();
    }
    setBusy(false);
    sending.current = false;
  };
  const asked = useRef(false);
  const canBiometric = !!biometrics.kind && !!biometrics.savedEmail;
  useEffect(() => {
    if (!canBiometric || asked.current) return;
    asked.current = true;
    void biometric();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it becomes possible
  }, [canBiometric]);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={{ padding: 20, gap: 16 }}
        keyboardShouldPersistTaps="handled"
      >
        <Title>С возвращением</Title>
        <Muted>Войдите, чтобы оформлять заказы и видеть свои цены.</Muted>
        {canBiometric && biometrics.kind && (
          <View style={{ gap: 6 }}>
            <Button
              testID="login-biometric"
              title={biometricAction(biometrics.kind)}
              icon={biometrics.kind === "face" ? "scan-outline" : "finger-print-outline"}
              loading={busy}
              onPress={biometric}
            />
            <Muted style={{ fontSize: 12, textAlign: "center" }}>
              {biometrics.savedEmail} · или войдите по паролю
            </Muted>
          </View>
        )}
        <Field
          testID="login-email"
          label="Email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="username"
          autoFocus={!canBiometric}
        />
        <Field
          testID="login-password"
          label="Пароль"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
          onSubmitEditing={submit}
        />
        {error && <Notice tone="error">{error}</Notice>}
        <Button
          testID="login-submit"
          title="Войти"
          loading={busy}
          disabled={!email.trim() || !password}
          onPress={submit}
        />
        <Pressable
          accessibilityRole="link"
          onPress={() => router.push("/forgot-password")}
          hitSlop={6}
        >
          <Txt style={{ color: colors.gold, fontFamily: fonts.sansSemi, textAlign: "center" }}>
            Забыли пароль?
          </Txt>
        </Pressable>
        <View style={{ flexDirection: "row", justifyContent: "center", gap: 6, marginTop: 8 }}>
          <Muted>Нет аккаунта?</Muted>
          <Pressable
            accessibilityRole="link"
            onPress={() => router.replace({ pathname: "/register", params: next ? { next } : {} })}
          >
            <Txt style={{ color: colors.gold, fontFamily: fonts.sansSemi }}>Зарегистрироваться</Txt>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
