// Recordings the bubble saved but could not turn into text (see PENDING_DIR in the bubble service),
// each with Retry. Retrying uses the app's own login, which is always fresh here.
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useEffect, useState } from "react";
import { AppState, Share, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { API_BASE_URL } from "../api.config";
import { useAuth } from "../auth/AuthContext";

const DIR = `${FileSystem.documentDirectory}mutter-pending/`;
const MIN_BYTES = 9_644; // the WAV header plus ~0.3 s of audio

async function listPending() {
  const names = await FileSystem.readDirectoryAsync(DIR).catch(() => []);
  const items = await Promise.all(names.map(async (name) => {
    const info = await FileSystem.getInfoAsync(DIR + name);
    const [time, persona] = name.replace(".wav", "").split("-");
    // A file written in the last 20 s may still be recording.
    const settled = info.exists && info.size > MIN_BYTES && Date.now() / 1000 - info.modificationTime > 20;
    return settled ? { name, persona, time: Number(time), seconds: Math.round((info.size - 44) / 32000) } : null;
  }));
  return items.filter(Boolean).sort((a, b) => b.time - a.time);
}

export default function PendingRecordings() {
  const { token } = useAuth();
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState({}); // name -> { busy, error, text }

  const load = useCallback(() => { listPending().then(setItems).catch(() => {}); }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 10_000);
    const subscription = AppState.addEventListener("change", (state) => state === "active" && load());
    return () => { clearInterval(timer); subscription.remove(); };
  }, [load]);

  const set = (name, value) => setStatus((all) => ({ ...all, [name]: value }));

  const retry = async ({ name, persona }) => {
    set(name, { busy: true });
    try {
      const response = await FileSystem.uploadAsync(`${API_BASE_URL}/api/speech-to-text-translate`, DIR + name, {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: "file",
        mimeType: "audio/wav",
        parameters: { persona: persona || "Work" },
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = JSON.parse(response.body || "{}");
      if (response.status !== 200 || !data.parsedOutput) throw new Error(data.error || "No words were heard");
      await FileSystem.deleteAsync(DIR + name, { idempotent: true });
      set(name, { text: data.parsedOutput });
    } catch (error) {
      set(name, { error: error.message || "Could not send it" });
    }
  };

  const remove = async (name) => {
    await FileSystem.deleteAsync(DIR + name, { idempotent: true });
    setItems((all) => all.filter((item) => item.name !== name));
  };

  // Keep a just-converted recording on screen (its file is gone) until it is dismissed.
  const done = Object.keys(status).filter((name) => status[name]?.text && !items.some((item) => item.name === name));
  const rows = [...items, ...done.map((name) => ({ name, time: Number(name.split("-")[0]) }))];
  if (!rows.length) return null;

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Recordings not sent</Text>
      {rows.map((item) => {
        const state = status[item.name] || {};
        return (
          <View key={item.name} style={styles.row}>
            <Text style={styles.meta}>
              {new Date(item.time).toLocaleString()}{item.seconds ? ` · ${item.seconds}s` : ""}
            </Text>
            {state.text ? <Text selectable style={styles.text}>{state.text}</Text> : null}
            {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
            <View style={styles.actions}>
              {state.text ? (
                <>
                  <Button label="Share" onPress={() => Share.share({ message: state.text })} />
                  <Button label="Done" quiet onPress={() => { set(item.name, undefined); load(); }} />
                </>
              ) : (
                <>
                  <Button label={state.busy ? "Sending…" : "Retry"} disabled={state.busy} onPress={() => retry(item)} />
                  <Button label="Delete" quiet disabled={state.busy} onPress={() => remove(item.name)} />
                </>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Button({ label, onPress, disabled, quiet }) {
  return (
    <TouchableOpacity accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={[styles.button, quiet && styles.quiet, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, quiet && styles.quietText]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "#ffffff", borderRadius: 18, padding: 16, marginTop: 12 },
  title: { fontSize: 16, fontWeight: "700", color: "#141316" },
  row: { marginTop: 12 },
  meta: { fontSize: 13, color: "#6b6675" },
  text: { fontSize: 15, color: "#141316", marginTop: 6 },
  error: { fontSize: 13, color: "#b3261e", marginTop: 4 },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  button: { minHeight: 44, justifyContent: "center", paddingHorizontal: 18, borderRadius: 12, backgroundColor: "#141316" },
  quiet: { backgroundColor: "#eeecf1" },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#ffffff", fontWeight: "600" },
  quietText: { color: "#141316" },
});
