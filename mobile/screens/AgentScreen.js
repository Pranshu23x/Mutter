// Mutter Agent (a separate Android app): start it, give it a task now, schedule
// tasks, and see what it did.
import { useCallback, useEffect, useState } from "react";
import { Linking, StyleSheet, TextInput, View } from "react-native";
import { ArrowLeft, Download, Play } from "lucide-react-native";
import { Agent } from "../agent";
import { Button, Card, IconButton, Kicker, ListBlock, PageHeader, Row, Screen, Toggle, Txt } from "../ui/components";
import { colors, fonts, radii } from "../ui/theme";

const STATE_LABEL = { running: "Running", done: "Done", failed: "Didn't finish", waiting: "Needs you" };
const STATE_COLOR = { running: colors.text, done: colors.success, failed: colors.danger, waiting: colors.accent };
const SOURCE_LABEL = { voice: "Voice", app: "App", schedule: "Scheduled", dictation: "Dictation", history: "History" };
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

function Field(props) {
  return (
    <TextInput
      placeholderTextColor={colors.faint}
      selectionColor={colors.accent}
      cursorColor={colors.accent}
      {...props}
      style={[styles.input, props.style]}
    />
  );
}

export default function AgentScreen({ navigation }) {
  const [state, setState] = useState(undefined); // undefined = loading, null = not installed
  const [tasks, setTasks] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [pinned, setPinned] = useState(false);
  const [offer, setOffer] = useState(true);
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

  // Tasks change while the agent works, so poll while this screen is open.
  useEffect(() => {
    refresh();
    Agent.isPinned().then(setPinned);
    Agent.isOfferOn().then(setOffer);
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

  // The empty run hands the agent this login first, so it can sign in to its server.
  const startAgent = async () => {
    await Agent.run("");
    Linking.openURL("mutteragent://start").catch(() => setError("Couldn't open Mutter Agent."));
  };

  const togglePinned = async () => {
    await Agent.setPinned(!pinned);
    setPinned(!pinned);
  };

  const toggleOffer = async () => {
    await Agent.setOfferOn(!offer);
    setOffer(!offer);
  };

  return (
    <Screen>
      <View style={{ paddingTop: 8 }}>
        <IconButton icon={ArrowLeft} onPress={() => navigation.goBack()} accessibilityLabel="Back" />
      </View>
      <PageHeader
        title="Mutter Agent"
        subtitle={
          state === undefined
            ? "Checking…"
            : state === null
              ? "A separate app that does tasks on your phone when you ask."
              : "Installed. Start it and it listens until you stop it."
        }
      />

      {state ? (
        <Button label="Start agent" icon={Play} variant="primary" size="lg" full onPress={startAgent} />
      ) : state === null ? (
        <Button label="Get Mutter Agent" icon={Download} variant="white" size="lg" full onPress={() => Linking.openURL(AGENT_APK_URL)} />
      ) : null}

      <ListBlock style={{ marginTop: 16 }}>
        <Row
          title="Keep the bubble on screen"
          subtitle="Hold it to give the agent a task from any app, not only over text boxes."
          right={<Toggle value={pinned} onChange={togglePinned} />}
        />
        <Row
          title="Offer “Do it” after dictating"
          subtitle="For 5 s after a dictation, tap Do it beside the bubble and the agent does it."
          right={<Toggle value={offer} onChange={toggleOffer} />}
        />
      </ListBlock>

      {error ? (
        <Txt variant="small" style={{ color: colors.danger, marginTop: 12 }}>
          {error}
        </Txt>
      ) : null}

      <Kicker style={{ marginTop: 26 }}>Do something now</Kicker>
      <Card style={{ gap: 10 }}>
        <Field value={command} onChangeText={setCommand} onSubmitEditing={run} placeholder="e.g. text Mom that I'm on my way" returnKeyType="go" />
        <Button label="Run" variant="white" size="md" full onPress={run} disabled={!command.trim()} />
      </Card>

      <Kicker style={{ marginTop: 26 }}>Scheduled</Kicker>
      <Card style={{ gap: 10 }}>
        {schedules.map((s) => (
          <View key={s.id} style={styles.item}>
            <View style={{ flex: 1 }}>
              <Txt variant="label">{s.command}</Txt>
              <Txt variant="mono" style={{ marginTop: 4 }}>
                {`${pad(s.hour)}:${pad(s.minute)} · ${s.daily ? "EVERY DAY" : "ONCE"}`}
              </Txt>
            </View>
            <Button
              label="Delete"
              variant="ghost"
              size="sm"
              onPress={async () => {
                await Agent.removeSchedule(s.id);
                setTimeout(refresh, 300);
              }}
            />
          </View>
        ))}
        <Field value={schedCommand} onChangeText={setSchedCommand} placeholder="Task, e.g. turn on dark theme" />
        <Field value={schedTime} onChangeText={setSchedTime} placeholder="Time, e.g. 21:30" keyboardType="numbers-and-punctuation" />
        <View style={styles.item}>
          <View style={{ flex: 1 }}>
            <Txt variant="label">Every day</Txt>
            <Txt variant="meta">{daily ? "Repeats daily" : "Runs once"}</Txt>
          </View>
          <Toggle value={daily} onChange={setDaily} />
        </View>
        <Button label="Add schedule" variant="quiet" size="md" full onPress={addSchedule} />
      </Card>

      <Kicker style={{ marginTop: 26 }}>Recent tasks</Kicker>
      {tasks.length === 0 ? (
        <Txt variant="small">Nothing yet.</Txt>
      ) : (
        <ListBlock>
          {tasks.map((t) => (
            <View key={t.id} style={styles.task}>
              <View style={{ flex: 1 }}>
                <Txt variant="label">{t.command}</Txt>
                <Txt variant="mono" style={{ marginTop: 4 }}>
                  {`${(SOURCE_LABEL[t.source] ?? t.source).toUpperCase()} · ${new Date(t.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                </Txt>
                {t.status ? (
                  <Txt variant="meta" numberOfLines={2} style={{ marginTop: 4 }}>
                    {t.status}
                  </Txt>
                ) : null}
              </View>
              <Txt style={[styles.state, { color: STATE_COLOR[t.state] || colors.text2 }]}>{STATE_LABEL[t.state] ?? t.state}</Txt>
            </View>
          ))}
        </ListBlock>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  input: {
    height: 48,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.bg,
    paddingHorizontal: 14,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
  },
  item: { flexDirection: "row", alignItems: "center", gap: 10 },
  task: { flexDirection: "row", alignItems: "flex-start", gap: 12, padding: 16 },
  state: { fontFamily: fonts.semibold, fontSize: 12.5 },
});
