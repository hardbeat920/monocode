import KVStorage from "expo-sqlite/kv-store";

export const Storage = {
  getItemSync(key: string): string | null {
    return KVStorage.getItemSync(key);
  },
  getItem(key: string): Promise<string | null> {
    return KVStorage.getItem(key);
  },
  setItem(key: string, value: string): Promise<void> {
    return KVStorage.setItem(key, value);
  },
  removeItem(key: string): Promise<void> {
    return KVStorage.removeItem(key);
  },
};
