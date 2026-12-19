const memoryFallback = new Map<string, string>();
const SECURE_PREFIX = "pulsecode.sec:";

function getWebLocalStorage(): globalThis.Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage access blocked (private browsing or non-DOM worker).
  }
  return null;
}

function readRaw(key: string): string | null {
  const store = getWebLocalStorage();
  if (store) {
    try {
      const value = store.getItem(key);
      if (value !== null) return value;
    } catch {
      // Fall through to in-memory cache.
    }
  }
  return memoryFallback.get(key) ?? null;
}

function writeRaw(key: string, value: string): void {
  memoryFallback.set(key, value);
  const store = getWebLocalStorage();
  if (store) {
    try {
      store.setItem(key, value);
    } catch {
      // Keep in-memory copy when quota or storage access fails.
    }
  }
}

function removeRaw(key: string): void {
  memoryFallback.delete(key);
  const store = getWebLocalStorage();
  if (store) {
    try {
      store.removeItem(key);
    } catch {
      // Ignore storage errors on removal.
    }
  }
}

export const Storage = {
  getItemSync(key: string): string | null {
    return readRaw(key);
  },
  async getItem(key: string): Promise<string | null> {
    return readRaw(key);
  },
  async setItem(key: string, value: string): Promise<void> {
    writeRaw(key, value);
  },
  async removeItem(key: string): Promise<void> {
    removeRaw(key);
  },
};

export const SecureStorage = {
  async getItemAsync(key: string): Promise<string | null> {
    return readRaw(`${SECURE_PREFIX}${key}`);
  },
  async setItemAsync(key: string, value: string): Promise<void> {
    writeRaw(`${SECURE_PREFIX}${key}`, value);
  },
  async deleteItemAsync(key: string): Promise<void> {
    removeRaw(`${SECURE_PREFIX}${key}`);
  },
};
