import Ionicons from "@expo/vector-icons/Ionicons";
import { LinearGradient } from "expo-linear-gradient";
import {
  Children,
  createContext,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type ScrollViewProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { EASE_OUT, NATIVE_DRIVER, useReduceMotion } from "@/lib/motion";
import { colors, fonts, radius, type } from "@/theme";

export type IconName = ComponentProps<typeof Ionicons>["name"];

// ---------- Text ----------

/** Text in the UI font. Custom fonts have one family per weight, so pass a family, not fontWeight. */
/**
 * The base text style is reading text: 16 pt on a 24 pt line (type.body). A fontSize passed in
 * without its own lineHeight gets the line it had before the base grew from 15/21: 21 up to 15 pt,
 * so smaller rows don't spread apart, and 1.3× above, since keeping a short line clips the top of
 * the glyphs on iOS (the order total at 28 pt showed only the lower half of «80 000 ₸»).
 */
export function fitLineHeight(style: StyleProp<TextStyle>): StyleProp<TextStyle> {
  const flat = StyleSheet.flatten(style);
  if (!flat || flat.lineHeight !== undefined || !flat.fontSize) return style;
  return [style, { lineHeight: flat.fontSize <= 15 ? 21 : Math.round(flat.fontSize * 1.3) }];
}

/**
 * True inside a Txt or Muted. A span nested in one («Новая сумма: <bold>80 000 ₸</bold>») takes
 * the paragraph's size and line from it, as a nested Text does: re-applying the base 16/24 would
 * set a bold amount bigger than the 14 pt sentence around it, on a taller line.
 */
const InText = createContext(false);

function BaseText({ base, style, children, ...props }: TextProps & { base: StyleProp<TextStyle> }) {
  const nested = useContext(InText);
  if (nested)
    return (
      <Text {...props} style={[styles.span, base, style]}>
        {children}
      </Text>
    );
  return (
    <Text {...props} style={[styles.text, base, fitLineHeight(style)]}>
      <InText.Provider value>{children}</InText.Provider>
    </Text>
  );
}

export function Txt(props: TextProps) {
  return <BaseText base={null} {...props} />;
}

export function Title({ style, ...props }: TextProps) {
  return <Text {...props} style={[styles.title, style]} />;
}

/** Brand names and small caps labels: "CHANEL", "ОБЪЁМ". */
export function Eyebrow({ style, ...props }: TextProps) {
  return <Text {...props} style={[styles.eyebrow, style]} />;
}

/**
 * A screen whose bottom bar (a pinned «Подтвердить заказ», «Провести продажу») must stay above
 * the keyboard. KeyboardAvoidingView measures itself against its parent, so under a stack header
 * it stops short by the header's height: this one finds where it sits in the window and passes
 * that as the offset.
 */
export function KeyboardAvoid({ children }: { children: ReactNode }) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);
  return (
    <View
      ref={ref}
      style={{ flex: 1 }}
      onLayout={() => ref.current?.measureInWindow((_x, y) => setTop(y))}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={top}
      >
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * A form that scrolls: registration, sign-in, the profile. KeyboardAvoidingView measured itself
 * against its parent, so in a modal sheet (and under a header) it stopped short and the keyboard
 * covered «Зарегистрироваться». iOS's own keyboard insets are measured in the window: the form
 * gets room for the keyboard wherever the sheet sits, the focused field is scrolled into view,
 * and a drag down takes the keyboard away. A tap on the page outside a field closes it too.
 */
export function FormScroll({ children, ...props }: ScrollViewProps) {
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      // The web's on-drag would close the keyboard as the browser scrolls to the focused field.
      keyboardDismissMode={Platform.select({
        ios: "interactive",
        android: "on-drag",
        default: "none",
      })}
      automaticallyAdjustKeyboardInsets
      {...props}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Playfair has no tenge sign: «до 30 000 ₸» in a serif line takes the sign from the UI font, not
 * from whatever the phone falls back to.
 */
export function withTenge(text: string): ReactNode {
  if (!text.includes("₸")) return text;
  return text.split("₸").flatMap((part, i) =>
    i === 0
      ? [part]
      : [
          <Text key={i} style={{ fontFamily: fonts.sans }}>
            ₸
          </Text>,
          part,
        ],
  );
}

export function Muted(props: TextProps) {
  return <BaseText base={styles.muted} {...props} />;
}

// ---------- Buttons ----------

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * A Pressable that answers the finger at once: it shrinks a little (0.97) and dims as soon as it
 * is touched, 100 ms, and comes back in 160 ms when let go. The scale takes the label and icon
 * with it, so it reads as a physical button. With «Reduce Motion» it only dims. Runs on the
 * native driver, so a busy JS thread doesn't hold it up. Takes a plain style, not a function.
 */
export function PressScale({
  style,
  disabled,
  onPressIn,
  onPressOut,
  scaleTo = 0.97,
  dimTo = 0.85,
  ...props
}: Omit<PressableProps, "style"> & {
  style?: StyleProp<ViewStyle>;
  scaleTo?: number;
  dimTo?: number;
}) {
  // 0 at rest, 1 pressed. A state, not a ref: it is read while rendering (the catalog does the same).
  const [press] = useState(() => new Animated.Value(0));
  const reduce = useReduceMotion();
  const to = (value: number, duration: number) =>
    Animated.timing(press, {
      toValue: value,
      duration,
      easing: EASE_OUT,
      useNativeDriver: NATIVE_DRIVER,
    }).start();
  // The style's own opacity (a disabled button's 0.5) stays the starting point.
  const base = StyleSheet.flatten(style)?.opacity ?? 1;
  const opacity = press.interpolate({ inputRange: [0, 1], outputRange: [base, base * dimTo] });
  const scale = press.interpolate({ inputRange: [0, 1], outputRange: [1, scaleTo] });
  return (
    <AnimatedPressable
      {...props}
      disabled={disabled}
      onPressIn={(e: GestureResponderEvent) => {
        to(1, 100);
        onPressIn?.(e);
      }}
      onPressOut={(e: GestureResponderEvent) => {
        to(0, 160);
        onPressOut?.(e);
      }}
      style={[style, { opacity }, !reduce && { transform: [{ scale }] }]}
    />
  );
}

/**
 * One rule for the kinds, as the critic proposed: one dark `primary` per screen (its main act),
 * `outline` for the acts beside it, `ghost` for links; `gold` only for wholesale (a request for
 * wholesale prices, granting them) and on the black camera screen, where a dark button is lost;
 * `danger` only for what can't be undone (a delete, a cancel, a refund).
 */
type ButtonKind = "primary" | "gold" | "outline" | "danger" | "ghost";

export function Button({
  title,
  onPress,
  kind = "primary",
  disabled,
  loading,
  icon,
  small,
  style,
  testID,
  accessibilityLabel,
}: {
  title: string;
  onPress?: () => void;
  kind?: ButtonKind;
  disabled?: boolean;
  loading?: boolean;
  icon?: IconName;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  /** When the title alone («↑») says too little to a screen reader. */
  accessibilityLabel?: string;
}) {
  const k = buttonKinds[kind];
  const off = disabled || loading;
  return (
    <PressScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={!!off}
      onPress={onPress}
      // A small button is 40 pt tall: the touch area reaches 44 pt.
      hitSlop={small ? { top: 2, bottom: 2 } : undefined}
      style={[
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: k.bg, borderColor: k.border },
        off && { opacity: 0.5 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={k.fg} size="small" />
      ) : (
        icon && <Ionicons name={icon} size={small ? 16 : 18} color={k.fg} />
      )}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        // Montserrat is wide: two buttons in a row («Оплата получена») shrink a little further.
        minimumFontScale={0.7}
        style={[styles.buttonText, small && styles.buttonTextSmall, { color: k.fg }]}
      >
        {title}
      </Text>
    </PressScale>
  );
}

const buttonKinds: Record<ButtonKind, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.velvet, fg: colors.white, border: colors.velvet },
  gold: { bg: colors.champagne, fg: colors.velvet, border: colors.champagne },
  outline: { bg: "transparent", fg: colors.ink, border: colors.ink },
  danger: { bg: colors.white, fg: colors.danger, border: colors.dangerLine },
  ghost: { bg: "transparent", fg: colors.gold, border: "transparent" },
};

/** A round icon button (favorites, share, close). */
export function IconButton({
  name,
  onPress,
  label,
  color = colors.ink,
  size = 22,
  style,
  testID,
}: {
  name: IconName;
  onPress: () => void;
  label: string;
  color?: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  return (
    <PressScale
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      scaleTo={0.9}
      dimTo={0.6}
      style={[styles.iconButton, style]}
    >
      <Ionicons name={name} size={size} color={color} />
    </PressScale>
  );
}

// ---------- Small pieces ----------

export function Chip({
  label,
  active,
  onPress,
  style,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const content = (
    <Text style={[styles.chipText, active && { color: colors.white }]} numberOfLines={1}>
      {label}
    </Text>
  );
  const chipStyle = [styles.chip, active && styles.chipActive, style];
  if (!onPress) return <View style={chipStyle}>{content}</View>;
  return (
    <PressScale
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={chipStyle}
    >
      {content}
    </PressScale>
  );
}

export function Badge({
  label,
  tone = "gold",
  small = false,
}: {
  label: string;
  tone?: "gold" | "ink";
  small?: boolean;
}) {
  return (
    <View
      style={[
        styles.badge,
        small && { paddingHorizontal: 6, paddingVertical: 1 },
        { backgroundColor: tone === "gold" ? colors.velvet : colors.white },
        tone === "ink" && styles.badgeInk,
      ]}
    >
      <Text
        style={[
          styles.badgeText,
          small && { fontSize: 11, letterSpacing: 0.4 },
          tone === "ink" && { color: colors.ink },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

/**
 * The brand's pearl (the O of KYKO): mother-of-pearl with a darker rim and a white shine at
 * the top left. Drawn, not a picture, so it is sharp at any size.
 */
export function Pearl({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View
      accessible={false}
      style={[
        styles.pearl,
        { width: size, height: size, borderRadius: size / 2 },
        size >= 40 && styles.pearlShadow,
        style,
      ]}
    >
      {/* Light from the top left: white into mother-of-pearl into a warm rim. */}
      <LinearGradient
        colors={["#ffffff", "#f3e6de", "#d6b4a7"]}
        locations={[0, 0.45, 1]}
        start={{ x: 0.2, y: 0.1 }}
        end={{ x: 0.85, y: 0.95 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.pearlShine} />
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.divider, style]} />;
}

type NoticeTone = "error" | "success" | "warn" | "info";

export function Notice({
  children,
  tone = "info",
  style,
}: {
  children: ReactNode;
  tone?: NoticeTone;
  style?: StyleProp<ViewStyle>;
}) {
  const t = noticeTones[tone];
  return (
    <View
      accessibilityRole={tone === "error" ? "alert" : undefined}
      style={[styles.notice, { backgroundColor: t.bg, borderColor: t.border }, style]}
    >
      {Children.toArray(children).every((c) => typeof c === "string" || typeof c === "number") ? (
        <Text style={[styles.noticeText, { color: t.fg }]}>{children}</Text>
      ) : (
        children
      )}
    </View>
  );
}

export const noticeTones: Record<NoticeTone, { bg: string; fg: string; border: string }> = {
  error: { bg: colors.dangerSoft, fg: colors.danger, border: colors.dangerLine },
  success: { bg: colors.okSoft, fg: colors.ok, border: "#a7f3d0" },
  warn: { bg: colors.warnSoft, fg: "#78350f", border: colors.warnLine },
  info: { bg: colors.white, fg: colors.muted, border: colors.line },
};

export function Loader({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.loader, style]}>
      <ActivityIndicator color={colors.gold} />
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  text,
  action,
}: {
  icon: IconName;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Ionicons name={icon} size={30} color={colors.gold} />
      </View>
      <Title style={styles.emptyTitle}>{title}</Title>
      {text && <Muted style={styles.emptyText}>{text}</Muted>}
      {action && <View style={{ marginTop: 18, alignSelf: "stretch" }}>{action}</View>}
    </View>
  );
}

/** An error with a way to try again. */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <EmptyState
      icon="cloud-offline-outline"
      title="Не удалось загрузить"
      text={message}
      action={onRetry && <Button title="Попробовать ещё раз" kind="outline" onPress={onRetry} />}
    />
  );
}

// ---------- Forms ----------

export function Field({
  label,
  hint,
  invalid = false,
  style,
  inputStyle,
  ...input
}: TextInputProps & {
  label: string;
  hint?: string;
  /** The field needs fixing: a red frame, and the hint in red. */
  invalid?: boolean;
  style?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
}) {
  return (
    <View style={[{ gap: 6 }, style]}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.muted}
        accessibilityLabel={label}
        accessibilityHint={invalid ? hint : undefined}
        // The phone and number keyboards on iPhone have no Return key: iOS draws a bar above them
        // with «Готово», which closes the keyboard (and submits, where the field submits).
        inputAccessoryViewButtonLabel={KEYBOARD_DONE}
        {...input}
        style={[
          styles.input,
          input.multiline && styles.inputMultiline,
          invalid && { borderColor: colors.danger },
          inputStyle,
        ]}
      />
      {hint && (
        <Muted style={[{ fontSize: 12 }, invalid && { color: colors.danger }]}>{hint}</Muted>
      )}
    </View>
  );
}

/** The label of the bar above the iPhone's number keyboards (Field, and bare number inputs). */
export const KEYBOARD_DONE = "Готово";

/** A row of the profile menu. */
export function MenuRow({
  icon,
  title,
  subtitle,
  onPress,
  danger,
  testID,
}: {
  icon: IconName;
  title: string;
  subtitle?: string;
  onPress: () => void;
  danger?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: colors.cream }]}
    >
      <Ionicons name={icon} size={20} color={danger ? colors.danger : colors.gold} />
      <View style={{ flex: 1 }}>
        <Txt style={[styles.menuTitle, danger && { color: colors.danger }]}>{title}</Txt>
        {subtitle && <Muted style={{ fontSize: 12 }}>{subtitle}</Muted>}
      </View>
      {!danger && <Ionicons name="chevron-forward" size={18} color={colors.faint} />}
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  text: { ...type.body, color: colors.ink },
  // A Txt inside a Txt: the base family and colour, the parent's size and line height.
  span: { fontFamily: type.body.fontFamily, color: colors.ink },
  muted: { color: colors.muted },
  title: { ...type.h1, color: colors.ink },
  // 11 pt: the smallest size Apple's HIG allows.
  eyebrow: { ...type.label, fontSize: 11, letterSpacing: 1, color: colors.muted },
  button: {
    minHeight: 52,
    borderRadius: radius.sm,
    borderWidth: 1,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  buttonSmall: { minHeight: 40, paddingHorizontal: 14 },
  buttonText: { ...type.label, fontSize: 12, letterSpacing: 1 },
  buttonTextSmall: { fontSize: 11 },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  chip: {
    borderWidth: 1,
    borderColor: colors.goldSoft,
    backgroundColor: colors.goldSoft,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  chipActive: { backgroundColor: colors.velvet, borderColor: colors.velvet },
  chipText: { fontFamily: fonts.sansMedium, fontSize: 13, color: colors.ink },
  badge: {
    borderRadius: 2,
    paddingHorizontal: 6,
    paddingVertical: 3,
    alignSelf: "flex-start",
  },
  badgeInk: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  badgeText: {
    fontFamily: fonts.sansBold,
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: colors.pearl,
  },
  pearl: {
    backgroundColor: "#ecdcd3",
    borderWidth: 1,
    borderColor: "#dcbdb1",
    overflow: "hidden",
  },
  pearlShadow: {
    shadowColor: "#2a070e",
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  pearlShine: {
    position: "absolute",
    top: "16%",
    left: "22%",
    width: "24%",
    height: "18%",
    borderRadius: 999,
    backgroundColor: colors.white,
    opacity: 0.9,
    transform: [{ rotate: "-30deg" }],
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
  },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  notice: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12 },
  noticeText: { fontFamily: fonts.sans, fontSize: 14, lineHeight: 20 },
  loader: { padding: 32, alignItems: "center", justifyContent: "center" },
  empty: { alignItems: "center", paddingHorizontal: 32, paddingVertical: 48 },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.goldSoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  emptyTitle: { ...type.h1, textAlign: "center" },
  emptyText: { textAlign: "center", marginTop: 6 },
  label: {
    fontFamily: fonts.sansSemi,
    fontSize: 12,
    letterSpacing: 0.4,
    color: colors.muted,
  },
  input: {
    // 16px: smaller text makes iOS zoom into the field (web build).
    fontFamily: fonts.sans,
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.field,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
  },
  inputMultiline: { minHeight: 96, textAlignVertical: "top" },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  menuTitle: { fontFamily: fonts.sansSemi, fontSize: 15 },
});
