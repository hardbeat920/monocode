import * as LocalAuthentication from "expo-local-authentication";

/**
 * Confirms allowing a tool call with the device's biometrics. Never allows on
 * its own: missing hardware, no enrollment, a cancellation or an error all
 * return false.
 */
export async function confirmAllowWithBiometrics(): Promise<boolean> {
  try {
    const [hasHardware, enrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    if (!hasHardware || !enrolled) return false;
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
