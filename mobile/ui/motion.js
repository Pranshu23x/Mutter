// Animated pieces: the live waveform, the dictation pill, words that arrive one by one
// (with animated strike-throughs for self-corrections) and the "One second…" shimmer.
import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Mic } from "lucide-react-native";
import { colors, fonts, motion } from "./theme";

// ---------------------------------------------------------------- waveform

function Bar({ index, count, active, color, width, maxHeight }) {
  const level = useSharedValue(0.12);
  // Symmetric envelope: tallest in the middle, tapering to dots at the ends.
  const centre = (count - 1) / 2;
  const envelope = 1 - Math.pow(Math.abs(index - centre) / (centre + 0.6), 1.6);

  useEffect(() => {
    cancelAnimation(level);
    if (active) {
      const period = 380 + ((index * 137) % 260);
      level.value = withDelay(
        (index * 53) % 300,
        withRepeat(
          withSequence(
            withTiming(0.35 + 0.65 * envelope, { duration: period, easing: Easing.inOut(Easing.sin) }),
            withTiming(0.18 + 0.3 * envelope, { duration: period * 0.8, easing: Easing.inOut(Easing.sin) })
          ),
          -1,
          true
        )
      );
    } else {
      // Idle: a slow ~6 % wobble so it never looks frozen.
      level.value = withRepeat(
        withSequence(
          withTiming(0.1 + 0.05 * envelope, { duration: 1400 + index * 40 }),
          withTiming(0.06, { duration: 1400 + index * 40 })
        ),
        -1,
        true
      );
    }
    return () => cancelAnimation(level);
  }, [active, envelope, index, level]);

  const style = useAnimatedStyle(() => ({
    height: Math.max(width, level.value * maxHeight),
    opacity: interpolate(level.value, [0.05, 1], [0.45, 1]),
  }));
  return <Animated.View style={[{ width, borderRadius: width / 2, backgroundColor: color }, style]} />;
}

export function Waveform({ active = true, bars = 24, color = colors.accent, height = 40, barWidth = 3.5, gap = 3.5, style }) {
  return (
    <View style={[{ height, flexDirection: "row", alignItems: "center", gap }, style]}>
      {Array.from({ length: bars }, (_, index) => (
        <Bar key={index} index={index} count={bars} active={active} color={color} width={barWidth} maxHeight={height} />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- shimmer text

export function Shimmer({ text, style }) {
  const sweep = useSharedValue(0);
  useEffect(() => {
    sweep.value = withRepeat(withTiming(1, { duration: 2500, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(sweep);
  }, [sweep]);
  const animated = useAnimatedStyle(() => ({
    opacity: interpolate(sweep.value, [0, 0.5, 1], [0.55, 1, 0.55]),
  }));
  return <Animated.Text style={[styles.shimmer, style, animated]}>{text}</Animated.Text>;
}

export function Spinner({ size = 20 }) {
  const turn = useSharedValue(0);
  useEffect(() => {
    turn.value = withRepeat(withTiming(1, { duration: 1000, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [turn]);
  const animated = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return (
    <Animated.View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 2,
          borderColor: "rgba(255,255,255,0.13)",
          borderTopColor: "rgba(255,255,255,0.6)",
        },
        animated,
      ]}
    />
  );
}

// ---------------------------------------------------------------- the pill

const fmt = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// state: "idle" (hairline handle) | "recording" | "processing" | "done"
export function DictationPill({ state = "recording", seconds = 0, style }) {
  const grow = useSharedValue(state === "idle" ? 0 : 1);
  useEffect(() => {
    grow.value = withTiming(state === "idle" || state === "done" ? 0 : 1, { duration: motion.base, easing: Easing.inOut(Easing.cubic) });
  }, [state, grow]);
  const capsule = useAnimatedStyle(() => ({
    width: interpolate(grow.value, [0, 1], [28, 188]),
    height: interpolate(grow.value, [0, 1], [5, 46]),
    borderRadius: interpolate(grow.value, [0, 1], [3, 23]),
    backgroundColor: interpolateColor(grow.value, [0, 1], ["rgba(255,255,255,0.28)", "#1A1A1A"]),
    borderColor: interpolateColor(grow.value, [0, 1], ["rgba(255,255,255,0)", "rgba(255,255,255,0.10)"]),
  }));
  const content = useAnimatedStyle(() => ({
    opacity: interpolate(grow.value, [0.55, 1], [0, 1], "clamp"),
    transform: [{ scale: interpolate(grow.value, [0.55, 1], [0.92, 1], "clamp") }],
  }));
  return (
    <View style={[styles.pillSlot, style]}>
      <Animated.View style={[styles.pill, capsule]}>
        <Animated.View style={[styles.pillContent, content]}>
          {state === "processing" ? (
            <>
              <Spinner size={18} />
              <Shimmer text="One second…" />
            </>
          ) : (
            <>
              <Mic size={18} color={colors.accent} fill={colors.accent} strokeWidth={1.6} />
              <Waveform bars={9} height={22} barWidth={3} gap={3} color={colors.accent} active={state === "recording"} />
              <Text style={styles.pillTimer}>{fmt(seconds)}</Text>
            </>
          )}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

// ---------------------------------------------------------------- words, one by one

// Memoised: a re-render of the parent (e.g. the demo pill changing phase) could reset
// a finished word's animated opacity on the new architecture and make it vanish.
const Word = memo(function Word({ word, struck, delay, dim, style }) {
  const shown = useSharedValue(0);
  const strike = useSharedValue(0);
  useEffect(() => {
    shown.value = withDelay(delay, withTiming(1, { duration: 280, easing: motion.ease }));
    if (struck) strike.value = withDelay(delay + 420, withTiming(1, { duration: 360, easing: Easing.inOut(Easing.cubic) }));
  }, [delay, shown, strike, struck]);
  const wordStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: (1 - shown.value) * 5 }],
    color: struck
      ? interpolateColor(strike.value, [0, 1], [dim ? colors.text2 : colors.text, "#6B6B6B"])
      : interpolateColor(shown.value, [0, 1], ["#5D5D5D", dim ? colors.text2 : colors.text]),
  }));
  const lineStyle = useAnimatedStyle(() => ({ width: `${strike.value * 100}%` }));
  return (
    <View style={styles.wordWrap}>
      <Animated.Text style={[styles.word, style, wordStyle]}>{word}</Animated.Text>
      {struck ? <Animated.View style={[styles.strike, lineStyle]} /> : null}
    </View>
  );
});

// text: a plain string, or segments [{ text, struck }]. Words fade in 60 ms apart.
export const WordReveal = memo(function WordReveal({ text, segments, step = 60, startDelay = 0, dim = false, style, wordStyle }) {
  const words = useMemo(() => {
    const parts = segments || [{ text: text || "", struck: false }];
    const list = [];
    for (const part of parts) {
      for (const word of part.text.split(/\s+/).filter(Boolean)) list.push({ word, struck: part.struck });
    }
    return list;
  }, [segments, text]);
  const key = words.map((w) => w.word).join(" ");
  return (
    <View key={key} style={[styles.words, style]}>
      {words.map((item, index) => (
        <Word key={index} word={item.word} struck={item.struck} delay={startDelay + index * step} dim={dim} style={wordStyle} />
      ))}
    </View>
  );
});

// Counts up to a number once (stats cards).
export function useCountUp(target, duration = 700) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    let frame;
    const start = Date.now();
    const from = 0;
    const step = () => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(from + (target - from) * eased));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);
  return value;
}

const styles = StyleSheet.create({
  shimmer: { fontFamily: fonts.medium, fontSize: 15, color: colors.text },
  pillSlot: { height: 52, alignItems: "center", justifyContent: "center" },
  pill: { borderWidth: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  pillContent: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14 },
  pillTimer: {
    fontFamily: fonts.semibold,
    fontSize: 15.5,
    color: "rgba(255,255,255,0.93)",
    fontVariant: ["tabular-nums"],
    minWidth: 34,
  },
  words: { flexDirection: "row", flexWrap: "wrap" },
  wordWrap: { marginRight: 6, marginBottom: 2, justifyContent: "center" },
  word: { fontFamily: fonts.medium, fontSize: 20, lineHeight: 28, letterSpacing: -0.3 },
  strike: { position: "absolute", left: 0, height: 2.5, borderRadius: 2, backgroundColor: colors.accent, top: "52%" },
});
