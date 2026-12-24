import { useCallback, useEffect, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { LinearGradient } from "expo-linear-gradient";
import { Linking, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SettingsRow, SoftTouchableOpacity, ToggleSettingsRow, styles } from "../App";
import { Agent } from "../agent";

const STATE_LABEL = { running: "Running", done: "Done", failed: "Didn't finish", waiting: "Needs you" };
const SOURCE_LABEL = { voice: "Voice", app: "App", schedule: "Scheduled" };
const pad = (n) => String(n).padStart(2, "0");
const AGENT_APK_URL = "https://mutter-agent.pranshukr006.workers.dev/mutter-agent.apk";

/** "7:30", "07:30", "19:05" -> { hour, minute }; null if it isn't a time. */
export function parseTime(text) {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(text || "");
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

export default function AgentScreen({ onBack }) {
  const [state, setState] = useState(undefined); // undefined = loading, null = not installed
  const [tasks, setTasks] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [pinned, setPinned] = useState(false);
  const [command, setCommand] = useState("");
  const [schedCommand, setSchedCommand] = useState("");
  const [schedTime, setSchedTime] = useState("");
  const [daily, setDaily] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const [s, t, sc] = await Promise.all([Agent.state(), Agent.tasks(), Agent.schedules()]);
    setState(s);
    setTasks(t);
    setSchedules(sc);
  }, []);

  // Live: tasks change while the agent works, so poll while this screen is open.
  useEffect(() => {
    refresh();
    Agent.isPinned().then(setPinned);
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, [refresh]);

  const run = async () => {
    if (!command.trim()) return;
    setError((await Agent.run(command.trim())) ? "" : "Install Mutter Agent first.");
    setCommand("");
    setTimeout(refresh, 300);
  };

  const addSchedule = async () => {
    const time = parseTime(schedTime);
    if (!schedCommand.trim() || !time) {
      setError("Give the task and a time like 07:30.");
      return;
    }
    const ok = await Agent.addSchedule(schedCommand.trim(), time.hour, time.minute, daily);
    setError(ok ? "" : "Install Mutter Agent first.");
    if (ok) {
      setSchedCommand("");
      setSchedTime("");
    }
    setTimeout(refresh, 300);
  };

  // Start: the agent listens until stopped (in its app, or with the Stop on its cloud at the top of the screen).
  // The empty run hands the agent this login first, so it can sign in to its server.
  const startAgent = async () => {
    await Agent.run("");
    Linking.openURL("mutteragent://start").catch(() => setError("Couldn't open Mutter Agent."));
  };

  const togglePinned = async () => {
    await Agent.setPinned(!pinned);
    setPinned(!pinned);
  };

  const status =
    state === undefined ? "Checking…"
      : state === null ? "Not installed. Install the Mutter Agent app to let Mutter do tasks for you."
        : "Installed. Tap Start agent: it listens until you stop it, from its app or the Stop on the cloud at the top.";

  return (
    <LinearGradient colors={["#cfe0ff", "#eaf1ff", "#ffffff"]} style={{ flex: 1 }}>
      <SafeAreaView style={styles.settingsSafe}>
        <StatusBar style="dark" />
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.settingsContent}
          keyboardShouldPersistTaps="handled">
          <View style={styles.settingsTopBar}>
            <SoftTouchableOpacity onPress={onBack} style={styles.settingsBackButton}>
              <Text style={styles.settingsBackGlyph}>{"\u2190"}</Text>
            </SoftTouchableOpacity>
            <Text style={styles.settingsTitle}>Agent</Text>
            <View style={styles.settingsTopSpacer} />
          </View>

          {state ? (
            <SoftTouchableOpacity onPress={startAgent} style={[local.button, local.start]}>
              <Text style={local.buttonText}>Start agent</Text>
            </SoftTouchableOpacity>
          ) : null}

          <View style={styles.settingsCard}>
            <SettingsRow title="Status" subtitle={status} />
            {state === null ? (
              <>
                <View style={styles.settingsDivider} />
                <SettingsRow title="Get Mutter Agent" subtitle="Download and install it, then come back here."
                  showChevron onPress={() => Linking.openURL(AGENT_APK_URL)} />
              </>
            ) : null}
            <View style={styles.settingsDivider} />
            <ToggleSettingsRow title="Keep the bubble on screen"
              description="So you can hold it and give the agent a task from any app, not only over text fields."
              value={pinned} onToggle={togglePinned} />
          </View>

          {error ? <Text style={local.error}>{error}</Text> : null}

          <Text style={styles.settingsSectionLabel}>DO SOMETHING NOW</Text>
          <View style={[styles.settingsCard, local.form]}>
            <TextInput style={local.input} value={command} onChangeText={setCommand} onSubmitEditing={run}
              placeholder="e.g. text Mom that I'm on my way" placeholderTextColor="#8a8fa3" returnKeyType="go" />
            <SoftTouchableOpacity onPress={run} style={local.button}>
              <Text style={local.buttonText}>Run</Text>
            </SoftTouchableOpacity>
          </View>

          <Text style={styles.settingsSectionLabel}>SCHEDULED</Text>
          <View style={[styles.settingsCard, local.form]}>
            {schedules.map((s) => (
              <View key={s.id} style={local.row}>
                <View style={{ flex: 1 }}>
                  <Text style={local.rowTitle}>{s.command}</Text>
                  <Text style={local.rowSub}>{`${pad(s.hour)}:${pad(s.minute)} · ${s.daily ? "every day" : "once"}`}</Text>
                </View>
                <SoftTouchableOpacity onPress={async () => { await Agent.removeSchedule(s.id); setTimeout(refresh, 300); }}
                  style={local.remove} accessibilityLabel={`Delete schedule ${s.command}`}>
                  <Text style={local.removeText}>Delete</Text>
                </SoftTouchableOpacity>
              </View>
            ))}
            <TextInput style={local.input} value={schedCommand} onChangeText={setSchedCommand}
              placeholder="Task, e.g. turn on dark theme" placeholderTextColor="#8a8fa3" />
            <TextInput style={local.input} value={schedTime} onChangeText={setSchedTime}
              placeholder="Time, e.g. 21:30" placeholderTextColor="#8a8fa3" keyboardType="numbers-and-punctuation" />
            <ToggleSettingsRow title="Every day" description={daily ? "Repeats daily" : "Runs once"}
              value={daily} onToggle={() => setDaily(!daily)} />
            <SoftTouchableOpacity onPress={addSchedule} style={local.button}>
              <Text style={local.buttonText}>Add schedule</Text>
            </SoftTouchableOpacity>
          </View>

          <Text style={styles.settingsSectionLabel}>RECENT TASKS</Text>
          <View style={[styles.settingsCard, local.form]}>
            {tasks.length === 0 ? <Text style={local.rowSub}>Nothing yet.</Text> : null}
            {tasks.map((t) => (
              <View key={t.id} style={local.row}>
                <View style={{ flex: 1 }}>
                  <Text style={local.rowTitle}>{t.command}</Text>
                  <Text style={local.rowSub}>
                    {`${SOURCE_LABEL[t.source] ?? t.source} · ${new Date(t.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                  </Text>
                  <Text style={local.rowSub} numberOfLines={2}>{t.status}</Text>
                </View>
                <Text style={[local.badge, t.state === "done" ? local.done : t.state === "failed" ? local.failed : t.state === "waiting" ? local.waiting : local.running]}>
                  {STATE_LABEL[t.state] ?? t.state}
                </Text>
              </View>
            ))}
          </View>
        </ScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
}

const local = StyleSheet.create({
  form: { padding: 14, gap: 10 },
  input: {
    borderWidth: 1, borderColor: "#d5dbea", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10,
    fontSize: 15, color: "#111827", backgroundColor: "#ffffff",
  },
  button: { backgroundColor: "#111827", borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  buttonText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  start: { backgroundColor: "#0A84FF", paddingVertical: 16, borderRadius: 16, marginBottom: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  rowTitle: { fontSize: 15, color: "#111827", fontWeight: "600" },
  rowSub: { fontSize: 13, color: "#5b6275", marginTop: 2 },
  remove: { paddingHorizontal: 10, paddingVertical: 6 },
  removeText: { color: "#b42318", fontSize: 14, fontWeight: "600" },
  badge: { fontSize: 12, fontWeight: "700", paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, overflow: "hidden" },
  done: { backgroundColor: "#dcfce7", color: "#166534" },
  failed: { backgroundColor: "#fee2e2", color: "#991b1b" },
  running: { backgroundColor: "#e0e7ff", color: "#3730a3" },
  waiting: { backgroundColor: "#fef3c7", color: "#92400e" },
  error: { color: "#b42318", fontSize: 14, marginTop: 8, marginHorizontal: 4 },
});
