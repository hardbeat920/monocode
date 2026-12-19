import { Storage } from "./storage.web";

const SECURE_PREFIX = "pulsecode.sec:";

export const SecureStorage = {
  async getItemAsync(key: string): Promise<string | null> {
    return Storage.getItem(`${SECURE_PREFIX}${key}`);
  },
  async setItemAsync(key: string, value: string): Promise<void> {
    await Storage.setItem(`${SECURE_PREFIX}${key}`, value);
  },
  async deleteItemAsync(key: string): Promise<void> {
    await Storage.removeItem(`${SECURE_PREFIX}${key}`);
  },
};
