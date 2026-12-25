// One-time move of everything the old app kept in AsyncStorage into SQLite, so an
// update keeps the user signed in and keeps their choices. Runs once per install.
import AsyncStorage from "@react-native-async-storage/async-storage";
import KV from "expo-sqlite/kv-store";
import { KEYS, getSetting, setSetting } from "./settings";

const OLD_KEYS = {
  "@mutter/voice-persona": [KEYS.PERSONA, (v) => v],
  "@mutter/welcome-seen": [KEYS.WELCOME_SEEN, (v) => v === "true"],
  "@mutter/permission-onboarding-done": [KEYS.SETUP_DONE, (v) => v === "true"],
  "@mutter/personalization": [KEYS.PERSONALIZATION, (v) => JSON.parse(v)],
  "@mutter/bubble-opacity": [KEYS.BUBBLE_OPACITY, (v) => Number(v)],
  "@mutter/bubble-enabled": [KEYS.BUBBLE_ENABLED, (v) => v === "true"],
};

let migration = null;

export function migrateFromAsyncStorage() {
  if (!migration) migration = run();
  return migration;
}

async function run() {
  if (getSetting(KEYS.MIGRATED_ASYNC_STORAGE, false)) return;
  try {
    const keys = await AsyncStorage.getAllKeys();
    const pairs = keys.length ? await AsyncStorage.multiGet(keys) : [];
    for (const [key, value] of pairs) {
      if (value == null) continue;
      if (OLD_KEYS[key]) {
        const [newKey, convert] = OLD_KEYS[key];
        try {
          if (getSetting(newKey, null) === null) setSetting(newKey, convert(value));
        } catch {
          // a malformed old value is simply dropped
        }
      } else if (key.startsWith("sb-") && key.includes("auth-token")) {
        // The Supabase session: copy it so the update does not sign anyone out.
        if ((await KV.getItem(key)) == null) await KV.setItem(key, value);
      }
    }
  } catch {
    // AsyncStorage unavailable: nothing to move
  }
  setSetting(KEYS.MIGRATED_ASYNC_STORAGE, true);
}
