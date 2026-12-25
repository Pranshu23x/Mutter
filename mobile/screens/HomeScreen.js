// Home: is Mutter on, what you've said today, a place to try it, and the latest
// dictations (each with its recording).
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { ArrowRight, Copy, Eraser, Languages, RotateCcw, Sparkles } from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import { useAuth } from "../auth/AuthContext";
import { useUsage } from "../auth/UsageContext";
import { useApp } from "../AppContext";
import { SCREENS } from "../routes";
import { KEYS, getSetting, setSetting, usePersistentState } from "../db/settings";
import { countWords, useDictations, useStats } from "../db/dictations";
import { languageByCode } from "../config/languages";
import {
  Button,
  Card,
  IconButton,
  Kicker,
  ListBlock,
  PressScale,
  Reveal,
  Screen,
  Toggle,
  Txt,
  useToast,
} from "../ui/components";
import { useCountUp, Waveform } from "../ui/motion";
import DictationRow from "../ui/DictationRow";
import { colors, fonts, radii } from "../ui/theme";

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5) return "Up late";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function Stat({ value, label, accent, suffix }) {
  const shown = useCountUp(value);
  return (
    <View style={styles.stat}>
      <Txt style={[styles.statValue, accent && { color: colors.accent }]} numberOfLines={1}>
        {shown.toLocaleString()}
        {suffix ? <Txt style={[styles.statSuffix, accent && { color: colors.accent }]}>{suffix}</Txt> : null}
      </Txt>
      <Txt variant="kicker" style={{ marginTop: 6 }} numberOfLines={1}>
        {label}
      </Txt>
    </View>
  );
}

function Scratchpad() {
  const toast = useToast();
  const [text, setText] = useState(() => getSetting(KEYS.SCRATCHPAD, ""));
  const [focused, setFocused] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const update = (next) => {
    setText(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSetting(KEYS.SCRATCHPAD, next), 350);
  };
  const words = countWords(text);
  return (
    <Card padded={false} style={[styles.scratch, focused && { borderColor: colors.lineStrong }]}>
      <View style={styles.scratchHead}>
        <Txt variant="kicker">Try it here</Txt>
        <View style={{ flex: 1 }} />
        {text ? (
          <>
            <IconButton
              icon={Copy}
              size={32}
              accessibilityLabel="Copy"
              onPress={async () => {
                await Clipboard.setStringAsync(text);
                toast("Copied");
              }}
            />
            <IconButton icon={Eraser} size={32} accessibilityLabel="Clear" onPress={() => update("")} />
          </>
        ) : null}
      </View>
      <TextInput
        value={text}
        onChangeText={update}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        multiline
        placeholder="Tap here, then hold the bubble and talk. Any language, any mix."
        placeholderTextColor={colors.faint}
        selectionColor={colors.accent}
        cursorColor={colors.accent}
        style={styles.scratchInput}
        textAlignVertical="top"
      />
      {words ? (
        <Txt variant="mono" style={styles.scratchCount}>
          {words} {words === 1 ? "WORD" : "WORDS"}
        </Txt>
      ) : null}
    </Card>
  );
}

export default function HomeScreen() {
  const navigation = useNavigation();
  const { email } = useAuth();
  const usage = useUsage();
  const { bubble, permissions, permissionsReady, openSetup } = useApp();
  const stats = useStats();
  const recent = useDictations({ limit: 3 });
  const [persona] = usePersistentState(KEYS.PERSONA, "Personal");
  const [outputLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");
  const [, setHistoryFilter] = usePersistentState(KEYS.HISTORY_FILTER, "all");
  const [toggling, setToggling] = useState(false);

  const checking = Object.values(permissions).includes("checking");
  const missing = [
    permissions.microphone !== "granted" && "microphone",
    permissions.overlay !== "granted" && "bubble",
    permissions.typing !== "granted" && "typing",
  ].filter(Boolean);
  const isAndroid = Platform.OS === "android";
  const on = bubble.enabled && permissionsReady;
  const letter = (email || "M").trim().charAt(0).toUpperCase();
  const today = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });

  const setOn = async (next) => {
    setToggling(true);
    try {
      if (next) await bubble.activateBubble();
      else await bubble.disableBubble();
    } finally {
      setToggling(false);
    }
  };

  return (
    <Screen>
      <Reveal index={0} style={styles.header}>
        <View style={{ flex: 1 }}>
          <Txt variant="kicker" style={{ marginBottom: 8 }}>
            {today}
          </Txt>
          <Txt variant="title">{greeting()}</Txt>
        </View>
        <PressScale
          onPress={() => navigation.navigate(SCREENS.ACCOUNT)}
          accessibilityRole="button"
          accessibilityLabel="Account"
          style={styles.avatar}
        >
          <Txt style={styles.avatarText}>{letter}</Txt>
        </PressScale>
      </Reveal>

      {/* Status: finish setup, or the on/off switch for the bubble */}
      {isAndroid && !checking && !permissionsReady ? (
        <Reveal index={1}>
          <Card style={styles.setupCard}>
            <Txt variant="kicker" style={{ color: colors.accent }}>
              {missing.length === 1 ? "One step left" : `${missing.length} steps left`}
            </Txt>
            <Txt variant="heading" style={{ marginTop: 10 }}>
              Finish setting up Mutter
            </Txt>
            <Txt variant="small" style={{ marginTop: 6 }}>
              Allow {missing.join(missing.length > 2 ? ", " : " and ").replace(/, ([^,]*)$/, " and $1")} so you can talk
              in any app and get clean text back.
            </Txt>
            <Button
              label="Continue setup"
              variant="primary"
              size="md"
              iconRight={ArrowRight}
              onPress={openSetup}
              style={{ marginTop: 16, alignSelf: "flex-start" }}
            />
          </Card>
        </Reveal>
      ) : (
        <Reveal index={1}>
          <Card style={styles.statusCard}>
            <View style={styles.statusTop}>
              <View style={[styles.liveDot, on && styles.liveDotOn]} />
              <View style={{ flex: 1 }}>
                <Txt variant="subheading">{on ? "Mutter is on" : "Mutter is off"}</Txt>
                <Txt variant="small" style={{ marginTop: 2 }}>
                  {on ? "Tap any text box, then hold the bubble and talk." : "Turn it on to talk in any app."}
                </Txt>
              </View>
              {isAndroid ? <Toggle value={on} onChange={setOn} disabled={toggling || checking} /> : null}
            </View>
            <View style={styles.wave}>
              <Waveform bars={28} height={26} barWidth={3} gap={4} active={on} color={on ? colors.accent : colors.surface4} />
            </View>
            <View style={styles.statusChips}>
              <PressScale onPress={() => navigation.navigate(SCREENS.STYLE)} style={styles.statusChip} haptic="select">
                <Sparkles size={14} color={colors.text2} strokeWidth={1.8} />
                <Txt style={styles.statusChipText}>{persona}</Txt>
              </PressScale>
              <PressScale onPress={() => navigation.navigate(SCREENS.LANGUAGE)} style={styles.statusChip} haptic="select">
                <Languages size={14} color={colors.text2} strokeWidth={1.8} />
                <Txt style={styles.statusChipText}>Writes in {languageByCode(outputLanguage).name}</Txt>
              </PressScale>
            </View>
          </Card>
        </Reveal>
      )}

      <Reveal index={2}>
        <Card padded={false} style={styles.stats}>
          <Stat value={stats.todayWords} label="Words today" />
          <View style={styles.statDivider} />
          <Stat value={stats.savedMinutes} label="Time saved" accent suffix=" min" />
          <View style={styles.statDivider} />
          <Stat value={stats.streak} label="Day streak" />
        </Card>
      </Reveal>

      {stats.failed > 0 ? (
        <Reveal index={3}>
          <PressScale
            onPress={() => {
              setHistoryFilter("failed");
              navigation.navigate(SCREENS.HISTORY);
            }}
            accessibilityRole="button"
            style={styles.failedBanner}
          >
            <View style={styles.failedIcon}>
              <RotateCcw size={16} color={colors.accent} strokeWidth={2} />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="label">
                {stats.failed} {stats.failed === 1 ? "recording" : "recordings"} not sent
              </Txt>
              <Txt variant="meta" style={{ marginTop: 2 }}>
                Saved on your phone. Tap to send again.
              </Txt>
            </View>
            <ArrowRight size={16} color={colors.faint} />
          </PressScale>
        </Reveal>
      ) : null}

      <Reveal index={4} style={{ marginTop: 22 }}>
        <Scratchpad />
      </Reveal>

      <Reveal index={5} style={{ marginTop: 28 }}>
        <Kicker
          right={
            recent.length ? (
              <PressScale
                onPress={() => {
                  setHistoryFilter("all");
                  navigation.navigate(SCREENS.HISTORY);
                }}
                haptic="select"
                hitSlop={10}
              >
                <Txt style={styles.seeAll}>See all</Txt>
              </PressScale>
            ) : null
          }
        >
          Recent
        </Kicker>
        {recent.length ? (
          <ListBlock>
            {recent.map((item) => (
              <DictationRow
                key={item.id}
                item={item}
                onPress={() => navigation.navigate(SCREENS.DETAIL, { id: item.id })}
              />
            ))}
          </ListBlock>
        ) : (
          <Card>
            <Txt variant="label">Nothing yet</Txt>
            <Txt variant="small" style={{ marginTop: 4 }}>
              Everything you say is saved here with its recording, so you can play it back, copy it, or send it again.
            </Txt>
          </Card>
        )}
      </Reveal>

      {usage.loaded && usage.limit > 0 ? (
        <Reveal index={6} style={{ marginTop: 28 }}>
          <View style={styles.usageRow}>
            <Txt variant="mono">
              {usage.usage.toLocaleString()} / {usage.limit.toLocaleString()} WORDS TODAY
            </Txt>
            <Txt variant="mono">{(usage.plan || "free").toUpperCase()}</Txt>
          </View>
          <View style={styles.usageTrack}>
            <View style={[styles.usageFill, { width: `${Math.round(usage.pct * 100)}%` }, usage.atLimit && { backgroundColor: colors.danger }]} />
          </View>
        </Reveal>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-end", paddingTop: 14, paddingBottom: 22, gap: 12 },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surface3,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  setupCard: { borderColor: "rgba(255,107,26,0.30)" },
  statusCard: { paddingBottom: 14 },
  statusTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.surface4, alignSelf: "flex-start", marginTop: 6 },
  liveDotOn: { backgroundColor: colors.accent },
  wave: { height: 40, alignItems: "center", justifyContent: "center", marginTop: 14, overflow: "hidden" },
  statusChips: { flexDirection: "row", gap: 8, marginTop: 12, flexWrap: "wrap" },
  statusChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    backgroundColor: colors.surface3,
    borderWidth: 1,
    borderColor: colors.line,
  },
  statusChipText: { fontFamily: fonts.medium, fontSize: 13, color: colors.text2 },
  stats: { flexDirection: "row", marginTop: 12, paddingVertical: 18 },
  stat: { flex: 1, alignItems: "center", paddingHorizontal: 6 },
  statValue: { fontFamily: fonts.semibold, fontSize: 26, lineHeight: 30, letterSpacing: -0.8, color: colors.text, fontVariant: ["tabular-nums"] },
  statSuffix: { fontFamily: fonts.medium, fontSize: 14, letterSpacing: 0, color: colors.text2 },
  statDivider: { width: StyleSheet.hairlineWidth, backgroundColor: colors.lineStrong, marginVertical: 4 },
  failedBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 12,
    padding: 14,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: "rgba(255,107,26,0.30)",
  },
  failedIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  scratch: { minHeight: 150 },
  scratchHead: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12, minHeight: 44 },
  scratchInput: {
    fontFamily: fonts.regular,
    fontSize: 17,
    lineHeight: 25,
    color: colors.text,
    minHeight: 90,
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 16,
  },
  scratchCount: { position: "absolute", right: 16, bottom: 10 },
  seeAll: { fontFamily: fonts.medium, fontSize: 13, color: colors.text2 },
  usageRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 8 },
  usageTrack: { height: 2, backgroundColor: colors.surface4, borderRadius: 1, overflow: "hidden" },
  usageFill: { height: 2, backgroundColor: colors.accent },
});
