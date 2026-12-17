import * as LocalAuthentication from "expo-local-authentication";
import { Platform } from "react-native";

/**
 * Confirms allowing a tool call with the device's biometrics or device
 * credentials. On Web Companion (no biometric hardware), asks for explicit
 * browser confirmation instead of failing unconditionally.
 */
export async function confirmAllowWithBiometrics(): Promise<boolean> {
  if (Platform.OS === "web") {
    return typeof window !== "undefined" && typeof window.confirm === "function"
      ? window.confirm("Allow this tool call?")
      : false;
  }
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: "Confirm tool approval",
      cancelLabel: "Cancel",
      disableDeviceFallback: false,
    });
    return result.success;
  } catch {
    return false;
  }
}
