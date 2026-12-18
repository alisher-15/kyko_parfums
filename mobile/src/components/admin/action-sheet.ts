import { ActionSheetIOS, Alert, Platform } from "react-native";

export interface SheetAction {
  label: string;
  run: () => void;
  destructive?: boolean;
}

/**
 * A screen's «Ещё» menu in the system's own look: iOS's action sheet, Android's dialog with a
 * button for each action (it shows at most two besides «Отмена»), the web's confirm for each in
 * turn.
 */
export function showActions(title: string, actions: SheetAction[]): void {
  if (Platform.OS === "ios") {
    const destructive = actions.findIndex((a) => a.destructive);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: [...actions.map((a) => a.label), "Отмена"],
        cancelButtonIndex: actions.length,
        destructiveButtonIndex: destructive >= 0 ? destructive : undefined,
      },
      (i) => {
        if (i < actions.length) actions[i].run();
      },
    );
    return;
  }
  if (Platform.OS === "web") {
    actions.find((a) => globalThis.confirm?.(`${a.label}?`))?.run();
    return;
  }
  Alert.alert(
    title,
    undefined,
    [
      ...actions.map((a) => ({
        text: a.label,
        style: a.destructive ? ("destructive" as const) : ("default" as const),
        onPress: a.run,
      })),
      { text: "Отмена", style: "cancel" as const },
    ],
    { cancelable: true },
  );
}
