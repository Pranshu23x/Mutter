// One saved dictation in a list: play the raw recording, read the text, retry if it
// was never sent. Used by Home (recent) and History.
import { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Pause, Play, RotateCcw, Star } from "lucide-react-native";
import { useAuth } from "../auth/AuthContext";
import { cancelRetry, ensureLocalAudio, retryDictation } from "../db/dictations";
import { languageByCode } from "../config/languages";
import { PressScale, Txt, tap, useToast } from "./components";
import { Spinner } from "./motion";
import { formatClock, usePlayer } from "./player";
import { colors, fonts, radii } from "./theme";

export const timeLabel = (ms) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function dayLabel(ms) {
  const date = new Date(ms);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

// Retry with the dictation's own style and language unless told otherwise.
export function useRetry() {
  const { token } = useAuth();
  const toast = useToast();
  return useCallback(
    async (item, overrides = {}) => {
      tap();
      try {
        await retryDictation(item.id, {
          token,
          persona: overrides.persona || item.persona,
          outputLanguage: overrides.outputLanguage || item.output_language,
        });
        tap("success");
        toast("Done. New version saved");
        return true;
      } catch (error) {
        if (error.cancelled) {
          toast(error.message);
          return false;
        }
        tap("warn");
        const message = error.message || "Couldn't send it. Try again";
        // Inside a sheet (a native modal) a toast would sit underneath it.
        if (overrides.onError) overrides.onError(message);
        else toast(message);
        return false;
      }
    },
    [token, toast]
  );
}

export function PlayButton({ item, size = 34 }) {
  const player = usePlayer();
  const { token } = useAuth();
  const toast = useToast();
  const [fetching, setFetching] = useState(false);
  const isCurrent = player.currentId === item.id;
  const playing = isCurrent && player.playing;
  const disabled = (!item.audio_uri && !item.remote_audio) || fetching;
  const Icon = playing ? Pause : Play;
  const onPress = async () => {
    if (item.audio_uri) {
      player.toggle(item);
      return;
    }
    // Older dictation: its recording is on the account. Fetch it once, then play.
    setFetching(true);
    try {
      const uri = await ensureLocalAudio(item, token);
      player.toggle({ ...item, audio_uri: uri });
    } catch (error) {
      toast(error.message || "Couldn't get the recording");
    } finally {
      setFetching(false);
    }
  };
  if (fetching) {
    return (
      <View style={[styles.play, { width: size, height: size, borderRadius: size / 2 }]}>
        <Spinner size={14} />
      </View>
    );
  }
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled}
      haptic="select"
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={playing ? "Pause recording" : "Play recording"}
      style={[
        styles.play,
        { width: size, height: size, borderRadius: size / 2 },
        playing && styles.playActive,
        disabled && { opacity: 0.35 },
      ]}
    >
      <Icon
        size={Math.round(size * 0.4)}
        color={playing ? colors.onAccent : colors.text}
        fill={playing ? colors.onAccent : colors.text}
        strokeWidth={1.6}
        style={!playing ? { marginLeft: 2 } : null}
      />
    </PressScale>
  );
}

export default function DictationRow({ item, onPress, showDay = false }) {
  const retry = useRetry();
  const player = usePlayer();
  const [busy, setBusy] = useState(false);
  const failed = item.status === "failed";
  const retrying = busy || item.status === "retrying";
  const isCurrent = player.currentId === item.id;
  const body = item.text || item.transcript;
  const seconds = item.duration_ms ? item.duration_ms / 1000 : 0;
  const language = item.output_language && item.output_language !== "en" ? languageByCode(item.output_language).name : null;

  const meta = [
    showDay ? `${dayLabel(item.created_at)} ${timeLabel(item.created_at)}` : timeLabel(item.created_at),
    item.persona,
    language,
    isCurrent && player.duration && (player.playing || player.position > 0.05)
      ? `${formatClock(player.position)} / ${formatClock(player.duration)}`
      : seconds
        ? formatClock(seconds)
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // The body already says "not turned into text"; only add a line for a specific reason.
  const reason = item.error && !/^not sent/i.test(item.error) ? item.error : null;
  const failedLine = failed ? [body ? "NOT SENT" : null, reason].filter(Boolean).join(" · ") : "";

  return (
    <PressScale onPress={onPress} scaleTo={0.985} haptic="select" accessibilityRole="button">
      <View style={styles.row}>
        <PlayButton item={item} />
        <View style={styles.text}>
          {body ? (
            <Txt variant="body" numberOfLines={2} style={styles.body}>
              {body}
            </Txt>
          ) : (
            <Txt variant="body" numberOfLines={2} style={[styles.body, { color: colors.muted }]}>
              {failed ? "Recording saved. Not turned into text yet." : "No words caught"}
            </Txt>
          )}
          <View style={styles.metaRow}>
            <Txt variant="mono" numberOfLines={1} style={{ flexShrink: 1 }}>
              {meta}
            </Txt>
            {item.starred ? <Star size={11} color={colors.accent} fill={colors.accent} /> : null}
          </View>
          {failedLine && !retrying ? (
            <Txt variant="mono" style={styles.failed} numberOfLines={1}>
              {failedLine}
            </Txt>
          ) : null}
        </View>
        {retrying ? (
          <PressScale
            onPress={() => cancelRetry(item.id)}
            haptic="select"
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Cancel sending this recording"
            style={[styles.retry, styles.cancel]}
          >
            <Spinner size={14} />
            <Txt style={[styles.retryText, { color: colors.text }]}>Cancel</Txt>
          </PressScale>
        ) : failed ? (
          <PressScale
            onPress={async () => {
              setBusy(true);
              await retry(item);
              setBusy(false);
            }}
            haptic={null}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Retry this recording"
            style={styles.retry}
          >
            <RotateCcw size={14} color={colors.onAccent} strokeWidth={2.2} />
            <Txt style={styles.retryText}>Retry</Txt>
          </PressScale>
        ) : null}
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 14, paddingVertical: 14 },
  play: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface3,
    borderWidth: 1,
    borderColor: colors.line,
    marginTop: 1,
  },
  playActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  text: { flex: 1, gap: 6 },
  body: { color: colors.textBody },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  failed: { color: colors.accent, fontSize: 11, letterSpacing: 0.6 },
  retry: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "center",
  },
  cancel: { backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.line },
  retryText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.onAccent },
});
