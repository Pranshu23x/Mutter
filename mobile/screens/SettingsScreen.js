// Settings: only things that really change something.
import { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Platform, StyleSheet, View } from "react-native";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import {
  Bot,
  CircleDot,
  HardDrive,
  Languages,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react-native";
import appJson from "../app.json";
import { API_BASE_URL } from "../api.config";
import { useAuth } from "../auth/AuthContext";
import { usePlan } from "../auth/PlanContext";
import { useApp } from "../AppContext";
import { SCREENS } from "../routes";
import { KEYS, usePersistentState } from "../db/settings";
import { deleteAllDictations, pruneAudioOlderThan, storageUsedBytes, useStats } from "../db/dictations";
import { languageByCode } from "../config/languages";
import { Kicker, ListBlock, PageHeader, PressScale, Reveal, Row, Screen, Segmented, Toggle, Txt, useToast } from "../ui/components";
import { colors, fonts } from "../ui/theme";

const formatBytes = (bytes) => {
  if (!bytes) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
};

const OPACITY = [
  { value: 0.5, label: "50%" },
  { value: 0.7, label: "70%" },
  { value: 0.9, label: "90%" },
  { value: 1, label: "100%" },
];

const KEEP = [
  { value: "forever", label: "Forever" },
  { value: 30, label: "30 days" },
  { value: 7, label: "7 days" },
];

export default function SettingsScreen() {
  const navigation = useNavigation();
  const toast = useToast();
  const { email } = useAuth();
  const { planLabel } = usePlan();
  const { bubble, permissions, permissionsReady, openSetup } = useApp();
  const stats = useStats();
  const [persona] = usePersistentState(KEYS.PERSONA, "Personal");
  const [outputLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");
  const [keepAudio, setKeepAudio] = usePersistentState(KEYS.KEEP_AUDIO, "forever");
  const [storage, setStorage] = useState(null);
  const [toggling, setToggling] = useState(false);
  const isAndroid = Platform.OS === "android";

  const refreshStorage = useCallback(() => {
    storageUsedBytes()
      .then(setStorage)
      .catch(() => setStorage(null));
  }, []);
  useFocusEffect(refreshStorage);
  useEffect(refreshStorage, [stats.total, stats.failed, refreshStorage]);

  const missing = Object.values(permissions).filter((state) => state !== "granted" && state !== "checking").length;
  const opacity = OPACITY.reduce((best, option) =>
    Math.abs(option.value - bubble.opacity) < Math.abs(best.value - bubble.opacity) ? option : best
  ).value;

  const setBubbleOn = async (next) => {
    setToggling(true);
    try {
      if (next) {
        const ok = await bubble.activateBubble();
        if (!ok) openSetup();
      } else {
        await bubble.disableBubble();
      }
    } finally {
      setToggling(false);
    }
  };

  const changeKeep = async (value) => {
    setKeepAudio(value);
    if (value !== "forever") {
      const removed = await pruneAudioOlderThan(value);
      refreshStorage();
      if (removed) toast(`Removed ${removed} old ${removed === 1 ? "recording" : "recordings"}`);
    }
  };

  const clearAll = () =>
    Alert.alert(
      "Clear all history?",
      "Every dictation and recording on this phone is deleted. This can't be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear",
          style: "destructive",
          onPress: async () => {
            await deleteAllDictations();
            refreshStorage();
            toast("History cleared");
          },
        },
      ]
    );

  return (
    <Screen>
      <PageHeader title="Settings" />

      <Reveal index={0}>
        <PressScale onPress={() => navigation.navigate(SCREENS.ACCOUNT)} scaleTo={0.985} haptic="select" style={styles.account}>
          <View style={styles.avatar}>
            <Txt style={styles.avatarText}>{(email || "M").charAt(0).toUpperCase()}</Txt>
          </View>
          <View style={{ flex: 1 }}>
            <Txt variant="label" numberOfLines={1}>
              {email || "Signed in"}
            </Txt>
            <Txt variant="meta" style={{ marginTop: 2 }}>
              {planLabel} plan · Manage account
            </Txt>
          </View>
        </PressScale>
      </Reveal>

      <Reveal index={1} style={styles.section}>
        <Kicker>Writing</Kicker>
        <ListBlock>
          <Row icon={Languages} title="Writes in" value={languageByCode(outputLanguage).name} onPress={() => navigation.navigate(SCREENS.LANGUAGE)} />
          <Row icon={Sparkles} title="Style" value={persona} onPress={() => navigation.navigate(SCREENS.STYLE)} />
          <Row icon={SlidersHorizontal} title="Tune each style" onPress={() => navigation.navigate(SCREENS.PERSONALIZATION)} />
        </ListBlock>
        <Txt variant="meta" style={styles.note}>
          Speak in any of 22 Indian languages or English, mixed however you like.
        </Txt>
      </Reveal>

      {isAndroid ? (
        <Reveal index={2} style={styles.section}>
          <Kicker>Bubble</Kicker>
          <ListBlock>
            <Row
              icon={CircleDot}
              title="Show the bubble"
              subtitle="Appears when you tap a text box in any app"
              right={<Toggle value={bubble.enabled && permissionsReady} onChange={setBubbleOn} disabled={toggling} />}
            />
            <View style={styles.inlineControl}>
              <Txt variant="label" style={{ marginBottom: 10 }}>
                Opacity
              </Txt>
              <Segmented options={OPACITY} value={opacity} onChange={(value) => bubble.setOpacity(value)} />
            </View>
            <Row
              icon={ShieldCheck}
              title="Permissions"
              value={missing ? `${missing} missing` : "All set"}
              onPress={openSetup}
            />
          </ListBlock>
        </Reveal>
      ) : null}

      <Reveal index={3} style={styles.section}>
        <Kicker>Recordings</Kicker>
        <ListBlock>
          <View style={styles.inlineControl}>
            <Txt variant="label">Keep recordings</Txt>
            <Txt variant="meta" style={{ marginTop: 2, marginBottom: 10 }}>
              Text is always kept. Recordings let you play back and retry.
            </Txt>
            <Segmented options={KEEP} value={keepAudio} onChange={changeKeep} />
          </View>
          <Row
            icon={HardDrive}
            title="On this phone"
            value={`${(stats.total + (stats.failed || 0)).toLocaleString()} · ${storage == null ? "…" : formatBytes(storage)}`}
          />
          <Row icon={Trash2} title="Clear history" destructive onPress={clearAll} />
        </ListBlock>
        <Txt variant="meta" style={styles.note}>
          History is stored only on this phone, in its own database. It is not used to train any model.
        </Txt>
      </Reveal>

      <Reveal index={4} style={styles.section}>
        <Kicker>More</Kicker>
        <ListBlock>
          {isAndroid ? <Row icon={Bot} title="Mutter Agent" subtitle="Let Mutter do tasks for you" onPress={() => navigation.navigate(SCREENS.AGENT)} /> : null}
          <Row icon={Lock} title="Privacy" onPress={() => Linking.openURL(`${API_BASE_URL}/privacy`).catch(() => {})} />
        </ListBlock>
      </Reveal>

      <Txt variant="mono" style={styles.version}>
        MUTTER {appJson.expo.version}
      </Txt>
    </Screen>
  );
}

const styles = StyleSheet.create({
  account: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 16,
    borderRadius: 16,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontFamily: fonts.semibold, fontSize: 17, color: colors.onAccent },
  section: { marginTop: 26 },
  inlineControl: { paddingHorizontal: 16, paddingVertical: 14 },
  note: { marginTop: 10, marginHorizontal: 4 },
  version: { textAlign: "center", marginTop: 32 },
});
