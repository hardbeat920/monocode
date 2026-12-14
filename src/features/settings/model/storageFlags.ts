import { readStorageWithLegacy } from "../../../shared/lib/storageMigration";
import { schedulePreferencesMirror } from "./kvPreferences";

export function readFlag(key: string): boolean | null {
  try {
    const raw = readStorageWithLegacy(key);
    if (raw == null) return null;
    return raw === "1" || raw === "true";
  } catch {
    return null;
  }
}

export function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
    schedulePreferencesMirror();
  } catch {
    // private mode / quota
  }
}
