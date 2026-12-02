import * as WebBrowser from "expo-web-browser";
import { Linking, Platform } from "react-native";
import { colors } from "@/theme";

/**
 * A page of the shop's website (the privacy policy, the offer, «Контакты и помощь») opened inside
 * the app: Safari's sheet on iOS, a Custom Tab on Android, so the customer doesn't leave the app
 * (Apple's HIG). Links to other apps (WhatsApp, Telegram, YouTube) keep `Linking.openURL`.
 */
export async function openPage(url: string): Promise<void> {
  if (Platform.OS === "web") {
    await Linking.openURL(url);
    return;
  }
  try {
    await WebBrowser.openBrowserAsync(url, {
      controlsColor: colors.velvet,
      toolbarColor: colors.cream,
      dismissButtonStyle: "close",
      presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET,
    });
  } catch {
    // No in-app browser (another one is open, or none on this Android): the system's browser.
    await Linking.openURL(url);
  }
}
