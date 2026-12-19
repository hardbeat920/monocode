import * as SecureStore from "expo-secure-store";

export const SecureStorage = {
  getItemAsync(key: string): Promise<string | null> {
    return SecureStore.getItemAsync(key);
  },
  setItemAsync(key: string, value: string): Promise<void> {
    return SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  },
  deleteItemAsync(key: string): Promise<void> {
    return SecureStore.deleteItemAsync(key);
  },
};
