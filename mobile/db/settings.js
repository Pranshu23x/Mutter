// App state that must survive restarts (persona, language, onboarding progress,
// bubble preferences, last open tab...). Stored in the settings table as JSON.
// Reads are synchronous so the first frame already shows the saved state: no
// loading spinners while preferences are fetched.
import { useCallback, useEffect, useState } from "react";
import { getDb, notifyChange, subscribe } from "./database";

export const KEYS = Object.freeze({
  PERSONA: "persona",
  PERSONALIZATION: "personalization",
  OUTPUT_LANGUAGE: "outputLanguage",
  WELCOME_SEEN: "welcomeSeen",
  SETUP_DONE: "setupDone",
  BUBBLE_ENABLED: "bubbleEnabled",
  BUBBLE_OPACITY: "bubbleOpacity",
  KEEP_AUDIO: "keepAudio",
  HISTORY_FILTER: "historyFilter",
  LAST_TAB: "lastTab",
  SCRATCHPAD: "scratchpad",
  MIGRATED_ASYNC_STORAGE: "migratedAsyncStorage",
});

export function getSetting(key, fallback = null) {
  try {
    const row = getDb().getFirstSync("SELECT value FROM settings WHERE key = ?", key);
    return row ? JSON.parse(row.value) : fallback;
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  const db = getDb();
  if (value === undefined || value === null) {
    db.runSync("DELETE FROM settings WHERE key = ?", key);
  } else {
    db.runSync(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      key,
      JSON.stringify(value),
      Date.now()
    );
  }
  notifyChange(`setting:${key}`);
}

// useState that is saved to SQLite and shared by every component using the same key.
export function usePersistentState(key, fallback) {
  const [value, setValue] = useState(() => getSetting(key, fallback));

  useEffect(
    () =>
      subscribe((topic) => {
        if (topic === `setting:${key}` || topic === "reset") {
          setValue(getSetting(key, fallback));
        }
      }),
    // fallback is a literal at every call site
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]
  );

  const update = useCallback(
    (next) => {
      const resolved = typeof next === "function" ? next(getSetting(key, fallback)) : next;
      setSetting(key, resolved);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key]
  );

  return [value, update];
}
