import * as RN from "react-native";
import type { AlertButton, AlertOptions } from "react-native";

function isWebPlatform(): boolean {
  try {
    return RN.Platform?.OS === "web";
  } catch {
    return false;
  }
}

/**
 * Cross-platform alert & confirm helper. React Native Web's `Alert.alert` is a
 * silent no-op, so Web Companion falls back to `window.alert` / `window.confirm`.
 */
export function showAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
): void {
  if (!isWebPlatform()) {
    if (options !== undefined) RN.Alert.alert(title, message, buttons, options);
    else if (buttons !== undefined) RN.Alert.alert(title, message, buttons);
    else RN.Alert.alert(title, message);
    return;
  }
  const text = message ? `${title}\n\n${message}` : title;
  if (!buttons || buttons.length <= 1) {
    if (typeof window !== "undefined" && typeof window.alert === "function") {
      window.alert(text);
    }
    buttons?.[0]?.onPress?.();
    return;
  }
  const nonCancel = buttons.filter((b) => b.style !== "cancel");
  const action = nonCancel[nonCancel.length - 1] ?? buttons[buttons.length - 1];
  const cancel = buttons.find((b) => b.style === "cancel");
  if (typeof window !== "undefined" && typeof window.confirm === "function") {
    if (window.confirm(text)) {
      action?.onPress?.();
    } else {
      cancel?.onPress?.();
    }
  }
}
