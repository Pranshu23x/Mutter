// One dictation: play the raw recording, read the clean text or what you actually
// said, see every version, copy/share it, or send it again with another style or language.
import { useEffect, useMemo, useState } from "react";
import { Alert, Share, StyleSheet, View, Pressable, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { FadeIn } from "react-native-reanimated";
import { File } from "expo-file-system";
import * as Clipboard from "expo-clipboard";
import { ArrowLeft, Bot, Copy, Pause, Play, RotateCcw, Share2, Star, Trash2 } from "lucide-react-native";
import { Agent } from "../agent";
import { cancelRetry, deleteDictation, listAttempts, setStarred, updateText, useDictation } from "../db/dictations";
import { OUTPUT_LANGUAGES, PERSONAS, languageByCode } from "../config/languages";
import { Button, Chips, IconButton, Kicker, PressScale, Segmented, Sheet, Txt, tap, useToast, SafeView } from "../ui/components";
import { Spinner } from "../ui/motion";
import { PlayButton, dayLabel, timeLabel, useRetry } from "../ui/DictationRow";
import { formatClock, usePlayer } from "../ui/player";
import { colors, fonts, motion, radii } from "../ui/theme";
import { SCREENS } from "../routes";

const BARS = 56;

// Real loudness of the saved WAV, sampled at BARS points (16-bit mono PCM).
function useWavePeaks(uri) {
  const [peaks, setPeaks] = useState(null);
  useEffect(() => {
    if (!uri) {
      setPeaks(null);
      return;
    }
    try {
      const file = new File(uri);
      const size = file.size || 0;
      if (size <= 44) return;
      const handle = file.open();
      const values = [];
      try {
        const span = (size - 44) / BARS;
        const chunk = Math.min(4096, Math.max(64, Math.floor(span) & ~1));
        for (let i = 0; i < BARS; i += 1) {
          handle.offset = 44 + Math.floor(i * span) - ((44 + Math.floor(i * span)) % 2);
          const bytes = handle.readBytes(chunk);
          let sum = 0;
          let count = 0;
          for (let j = 0; j + 1 < bytes.length; j += 2) {
            let sample = bytes[j] | (bytes[j + 1] << 8);
            if (sample >= 32768) sample -= 65536;
            sum += sample * sample;
            count += 1;
          }
          values.push(count ? Math.sqrt(sum / count) : 0);
        }
      } finally {
        handle.close();
      }
      const max = Math.max(...values, 1);
      setPeaks(values.map((v) => Math.max(0.08, Math.min(1, Math.pow(v / max, 0.7)))));
    } catch {
      setPeaks(null);
    }
  }, [uri]);
  return peaks;
}

function PlayerCard({ item }) {
  const player = usePlayer();
  const peaks = useWavePeaks(item.audio_uri);
  const [width, setWidth] = useState(0);
  const isCurrent = player.currentId === item.id;
  const playing = isCurrent && player.playing;
  const duration = isCurrent && player.duration ? player.duration : (item.duration_ms || 0) / 1000;
  const position = isCurrent ? player.position : 0;
  const progress = duration ? Math.min(1, position / duration) : 0;
  const bars = peaks || Array.from({ length: BARS }, () => 0.12);

  if (!item.audio_uri) {
    return (
      <View style={styles.player}>
        {item.remote_audio ? (
          <>
            <PlayButton item={item} size={52} />
            <Txt variant="small" style={{ flex: 1 }}>
              The recording is saved on your account. Tap play to bring it to this phone.
            </Txt>
          </>
        ) : (
          <Txt variant="small">There is no recording for this one. The text is kept.</Txt>
        )}
      </View>
    );
  }

  const seekTo = (x) => {
    if (!width || !duration) return;
    const fraction = Math.max(0, Math.min(1, x / width));
    if (!isCurrent) player.toggle(item);
    setTimeout(() => player.seek(fraction * duration), isCurrent ? 0 : 250);
  };

  return (
    <View style={styles.player}>
      <PressScale
        onPress={() => player.toggle(item)}
        accessibilityRole="button"
        accessibilityLabel={playing ? "Pause" : "Play recording"}
        style={styles.bigPlay}
      >
        {playing ? (
          <Pause size={20} color={colors.onAccent} fill={colors.onAccent} />
        ) : (
          <Play size={20} color={colors.onAccent} fill={colors.onAccent} style={{ marginLeft: 3 }} />
        )}
      </PressScale>
      <View style={{ flex: 1 }}>
        <Pressable
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          onPress={(event) => seekTo(event.nativeEvent.locationX)}
          style={styles.bars}
          accessibilityLabel="Seek"
        >
          {bars.map((value, index) => (
            <View
              key={index}
              style={[
                styles.bar,
                { height: 4 + value * 30, backgroundColor: index / bars.length < progress ? colors.accent : colors.surface4 },
              ]}
            />
          ))}
        </Pressable>
        <View style={styles.times}>
          <Txt variant="mono">{formatClock(position)}</Txt>
          <Txt variant="mono">{formatClock(duration)}</Txt>
        </View>
      </View>
    </View>
  );
}

function RetrySheet({ visible, onClose, item }) {
  const retry = useRetry();
  const [persona, setPersona] = useState(item.persona);
  const [language, setLanguage] = useState(item.output_language || "en");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (visible) {
      setPersona(item.persona);
      setLanguage(item.output_language || "en");
      setError(null);
    }
  }, [visible, item.persona, item.output_language]);
  // The recording's own language first; the order stays put while you pick.
  const languages = useMemo(() => {
    const current = languageByCode(item.output_language || "en");
    const rest = OUTPUT_LANGUAGES.filter((entry) => entry.code !== current.code);
    return [current, ...rest].map((entry) => ({ value: entry.code, label: entry.name }));
  }, [item.output_language]);
  return (
    <Sheet visible={visible} onClose={onClose} title="Send it again">
      <Txt variant="small" style={{ marginTop: -6, marginBottom: 18 }}>
        Uses the saved recording. The new version is added; the old ones stay in Versions.
      </Txt>
      <Kicker>Style</Kicker>
      <Chips options={PERSONAS.map((p) => ({ value: p.key, label: p.title }))} value={persona} onChange={setPersona} style={{ marginBottom: 18, marginRight: -20 }} />
      <Kicker>Write it in</Kicker>
      <Chips options={languages} value={language} onChange={setLanguage} style={{ marginBottom: error ? 14 : 24, marginRight: -20 }} />
      {error ? (
        <Txt variant="small" style={{ color: colors.accent, marginBottom: 14 }}>
          Didn't go through: {error}
        </Txt>
      ) : null}
      <Button
        label="Retry"
        icon={RotateCcw}
        variant="primary"
        size="lg"
        full
        loading={busy}
        onPress={async () => {
          setBusy(true);
          setError(null);
          const ok = await retry(item, { persona, outputLanguage: language, onError: setError });
          setBusy(false);
          if (ok) onClose();
        }}
      />
      {busy ? <Button label="Cancel" variant="ghost" size="lg" full style={{ marginTop: 8 }} onPress={() => cancelRetry(item.id)} /> : null}
    </Sheet>
  );
}

export default function DictationScreen({ route, navigation }) {
  const id = route.params?.id;
  const item = useDictation(id);
  const toast = useToast();
  const player = usePlayer();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState("clean");
  const [retryOpen, setRetryOpen] = useState(false);
  const attempts = useMemo(() => (item ? listAttempts(item.id) : []), [item]);
  const versions = attempts.filter((attempt) => attempt.text);

  useEffect(() => () => {
    if (player.currentId === id) player.stop();
    // stop only when leaving this screen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!item) {
    return (
      <SafeView style={styles.screen}>
        <View style={styles.topBar}>
          <IconButton icon={ArrowLeft} onPress={() => navigation.goBack()} accessibilityLabel="Back" />
        </View>
      </SafeView>
    );
  }

  const failed = item.status === "failed";
  const retrying = item.status === "retrying";
  const shown = tab === "raw" ? item.transcript : item.text;
  const meta = [
    `${dayLabel(item.created_at)}, ${timeLabel(item.created_at)}`,
    item.persona,
    languageByCode(item.output_language).name,
  ].join("  ·  ");

  const copy = async () => {
    const text = tab === "raw" ? item.transcript : item.text;
    if (!text) return;
    await Clipboard.setStringAsync(text);
    toast("Copied");
  };

  // Hand this dictation to Mutter Agent as a task: what you said, in your own words.
  const runAsTask = () => {
    const command = (item.transcript || item.text || "").trim().slice(0, 500);
    if (!command) return;
    Alert.alert("Run as an agent task?", command, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Run",
        onPress: async () => {
          if (await Agent.run(command, "history").catch(() => false)) {
            toast("Agent: on it");
          } else {
            toast("Get Mutter Agent first");
            navigation.navigate(SCREENS.AGENT);
          }
        },
      },
    ]);
  };

  const remove = () =>
    Alert.alert("Delete this dictation?", "The text and the recording are removed from this phone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          if (player.currentId === item.id) player.stop();
          await deleteDictation(item.id);
          navigation.goBack();
        },
      },
    ]);

  return (
    <SafeView style={styles.screen} edges={["top"]}>
      <View style={styles.topBar}>
        <IconButton icon={ArrowLeft} onPress={() => navigation.goBack()} accessibilityLabel="Back" />
        <View style={{ flex: 1 }} />
        <IconButton
          icon={Star}
          active={item.starred}
          color={item.starred ? colors.accent : colors.text}
          accessibilityLabel={item.starred ? "Unstar" : "Star"}
          onPress={() => {
            tap("select");
            setStarred(item.id, !item.starred);
          }}
        />
        <IconButton icon={Trash2} onPress={remove} accessibilityLabel="Delete" />
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 140 + insets.bottom }]} showsVerticalScrollIndicator={false}>
        <Animated.View entering={FadeIn.duration(motion.base)}>
          <Txt variant="kicker" style={{ marginBottom: 14 }}>
            {meta}
          </Txt>
          <PlayerCard item={item} />
          <Segmented
            style={{ marginTop: 20, marginBottom: 20 }}
            value={tab}
            onChange={setTab}
            options={[
              { value: "clean", label: "Clean" },
              { value: "raw", label: "What you said" },
              { value: "versions", label: versions.length > 1 ? `Versions ${versions.length}` : "Versions" },
            ]}
          />
        </Animated.View>

        {tab === "versions" ? (
          <View style={{ gap: 10 }}>
            {attempts.length === 0 ? (
              <Txt variant="small">One version so far. Retry with another style or language to make more; each one is kept here.</Txt>
            ) : (
              attempts.map((attempt) => (
                <View key={attempt.id} style={styles.version}>
                  <View style={styles.versionHead}>
                    <Txt variant="mono" style={{ flex: 1 }}>
                      {timeLabel(attempt.created_at)}  ·  {attempt.persona}  ·  {languageByCode(attempt.output_language).name}
                    </Txt>
                    {attempt.text && attempt.text === item.text ? (
                      <Txt variant="mono" style={{ color: colors.accent }}>
                        IN USE
                      </Txt>
                    ) : attempt.text ? (
                      <PressScale
                        onPress={() => {
                          updateText(item.id, attempt.text);
                          toast("Switched to this version");
                        }}
                        haptic="select"
                        hitSlop={8}
                      >
                        <Txt style={styles.useThis}>Use this</Txt>
                      </PressScale>
                    ) : null}
                  </View>
                  {attempt.text ? (
                    <Txt variant="body" selectable>
                      {attempt.text}
                    </Txt>
                  ) : (
                    <Txt variant="small" style={{ color: colors.danger }}>
                      Didn't go through: {attempt.error}
                    </Txt>
                  )}
                </View>
              ))
            )}
          </View>
        ) : retrying ? (
          <View style={styles.waiting}>
            <Spinner />
            <Txt variant="small" style={{ flex: 1 }}>Sending your recording…</Txt>
            <Button label="Cancel" size="sm" onPress={() => cancelRetry(item.id)} />
          </View>
        ) : shown ? (
          <Animated.View key={tab} entering={FadeIn.duration(motion.base)}>
            <Txt selectable style={tab === "raw" ? styles.rawText : styles.cleanText}>
              {shown}
            </Txt>
          </Animated.View>
        ) : (
          <View style={styles.notSent}>
            <Txt variant="heading">{failed ? "Not turned into text yet" : "Nothing here"}</Txt>
            <Txt variant="small" style={{ marginTop: 6 }}>
              {failed
                ? `${item.error || "It didn't go through."} The recording is safe on your phone. Send it again whenever you're online.`
                : "This version has no text."}
            </Txt>
          </View>
        )}
      </ScrollView>

      <View style={[styles.actions, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
        {failed || !item.text ? (
          <Button
            label="Retry"
            icon={RotateCcw}
            variant="primary"
            size="lg"
            style={{ flex: 1 }}
            disabled={retrying || (!item.audio_uri && !item.remote_audio)}
            onPress={() => setRetryOpen(true)}
          />
        ) : (
          <>
            <Button label="Copy" icon={Copy} variant="white" size="lg" style={{ flex: 1 }} onPress={copy} />
            <IconButton
              icon={Share2}
              size={52}
              accessibilityLabel="Share"
              onPress={() => Share.share({ message: tab === "raw" ? item.transcript || "" : item.text || "" }).catch(() => {})}
            />
            <IconButton
              icon={RotateCcw}
              size={52}
              accessibilityLabel="Retry with another style or language"
              onPress={() => (item.audio_uri || item.remote_audio ? setRetryOpen(true) : toast("There is no recording for this one"))}
            />
            {Agent.available ? (
              <IconButton icon={Bot} size={52} accessibilityLabel="Run as agent task" onPress={runAsTask} />
            ) : null}
          </>
        )}
      </View>

      <RetrySheet visible={retryOpen} onClose={() => setRetryOpen(false)} item={item} />
    </SafeView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  topBar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  content: { paddingHorizontal: 20, paddingTop: 10 },
  player: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 14,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  bigPlay: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  bars: { height: 36, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bar: { width: 2.5, borderRadius: 2 },
  times: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 },
  cleanText: { fontFamily: fonts.regular, fontSize: 19, lineHeight: 29, color: colors.text, letterSpacing: -0.2 },
  rawText: { fontFamily: fonts.regular, fontSize: 17, lineHeight: 27, color: colors.text2 },
  version: {
    padding: 14,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    gap: 8,
  },
  versionHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  useThis: { fontFamily: fonts.semibold, fontSize: 13, color: colors.text },
  waiting: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 20 },
  notSent: {
    padding: 18,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: "rgba(255,107,26,0.30)",
  },
  actions: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 12,
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
});
