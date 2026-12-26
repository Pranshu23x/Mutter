// Tune each style: one question per screen, with a live preview of how your words
// will look. Saved on the phone and on your account (the server applies it).
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeInRight, FadeOutLeft, useAnimatedStyle, withTiming } from "react-native-reanimated";
import { ArrowLeft, Check, X } from "lucide-react-native";
import { supabase } from "../lib/supabaseClient";
import { KEYS, getSetting, setSetting } from "../db/settings";
import { Button, IconButton, PressScale, Txt, tap, SafeView } from "../ui/components";
import { colors, fonts, motion, radii } from "../ui/theme";

const STEPS = [
  {
    key: "personal",
    title: "Personal messages",
    apps: "WhatsApp · Messages · Telegram",
    options: [
      { key: "formal", title: "Formal", caption: "Caps and punctuation", preview: "Are you free for lunch tomorrow? Let's do 12 if that works." },
      { key: "casual", title: "Casual", caption: "Caps, lighter punctuation", preview: "Are you free for lunch tomorrow? Let's do 12 if that works" },
      { key: "very-casual", title: "Very casual", caption: "No caps, no punctuation", preview: "are you free for lunch tomorrow let's do 12 if that works" },
    ],
  },
  {
    key: "work",
    title: "Work messages",
    apps: "Slack · Teams",
    options: [
      { key: "formal", title: "Formal", caption: "Caps and punctuation", preview: "If you're free, let's go over the results today. They look great." },
      { key: "casual", title: "Casual", caption: "Caps, lighter punctuation", preview: "If you're free let's go over the results today, they look great" },
      { key: "excited", title: "Excited", caption: "Caps and exclamation marks", preview: "If you're free, let's go over the results today! They look great!" },
    ],
  },
  {
    key: "email",
    title: "Email",
    apps: "Gmail · Outlook",
    options: [
      { key: "formal", title: "Formal", caption: "Greeting, paragraphs, sign-off", preview: "Hi Alex,\n\nThank you for your time today. I look forward to our next conversation.\n\nBest,\nSam" },
      { key: "casual", title: "Casual", caption: "Friendly and light", preview: "Hi Alex,\n\nGreat talking today, looking forward to the next one.\n\nSam" },
      { key: "brief", title: "Brief", caption: "Short and direct", preview: "Hi Alex, thanks for today. Talk soon.\nSam" },
    ],
  },
  {
    key: "other",
    title: "Everything else",
    apps: "Notes · Docs · ChatGPT",
    options: [
      { key: "formal", title: "Formal", caption: "Caps and punctuation", preview: "So far, I am enjoying the new workout routine, especially after a full night of rest." },
      { key: "casual", title: "Casual", caption: "Caps, lighter punctuation", preview: "So far I'm enjoying the new workout routine, especially after a full night of rest" },
      { key: "excited", title: "Excited", caption: "Caps and exclamation marks", preview: "So far I'm loving the new workout routine, especially after a full night of rest!" },
    ],
  },
];

const DEFAULTS = { personal: "casual", work: "formal", email: "formal", other: "casual" };

function Progress({ step }) {
  return (
    <View style={styles.progress}>
      {STEPS.map((entry, index) => (
        <Segment key={entry.key} filled={index <= step} />
      ))}
    </View>
  );
}

function Segment({ filled }) {
  const style = useAnimatedStyle(() => ({
    backgroundColor: withTiming(filled ? colors.accent : colors.surface4, { duration: motion.base }),
  }));
  return <Animated.View style={[styles.segment, style]} />;
}

export default function PersonalizationScreen({ navigation }) {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(() => ({ ...DEFAULTS, ...(getSetting(KEYS.PERSONALIZATION, null) || {}) }));
  const [saving, setSaving] = useState(false);
  const current = STEPS[step];
  const choice = selected[current.key];
  const preview = current.options.find((option) => option.key === choice) || current.options[0];
  const last = step === STEPS.length - 1;

  const finish = async () => {
    setSaving(true);
    setSetting(KEYS.PERSONALIZATION, selected);
    // The server reads this from the account, so every dictation uses it.
    await supabase?.auth?.updateUser({ data: { personalization: selected } }).catch(() => {});
    setSaving(false);
    tap("success");
    navigation.goBack();
  };

  return (
    <SafeView style={styles.screen}>
      <View style={styles.header}>
        {step > 0 ? (
          <IconButton icon={ArrowLeft} onPress={() => setStep(step - 1)} accessibilityLabel="Back" />
        ) : (
          <IconButton icon={X} onPress={() => navigation.goBack()} accessibilityLabel="Close" />
        )}
        <Progress step={step} />
        <Txt variant="mono" style={{ width: 40, textAlign: "right" }}>
          {step + 1}/{STEPS.length}
        </Txt>
      </View>

      <View style={{ flex: 1 }}>
      <Animated.View
        key={current.key}
        entering={FadeInRight.duration(320).easing(motion.ease)}
        exiting={FadeOutLeft.duration(160)}
        style={[StyleSheet.absoluteFill, styles.body]}
      >
        <Txt variant="kicker">{current.apps}</Txt>
        <Txt variant="display" style={{ marginTop: 12 }}>
          How should {current.title.toLowerCase()} sound?
        </Txt>

        <Animated.View key={choice} entering={FadeIn.duration(motion.base)} style={styles.preview}>
          <Txt style={styles.previewText}>{preview.preview}</Txt>
        </Animated.View>

        <View style={{ gap: 10, marginTop: 18 }}>
          {current.options.map((option) => {
            const active = option.key === choice;
            return (
              <PressScale
                key={option.key}
                onPress={() => setSelected((prev) => ({ ...prev, [current.key]: option.key }))}
                haptic="select"
                scaleTo={0.985}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                style={[styles.option, active && styles.optionActive]}
              >
                <View style={{ flex: 1 }}>
                  <Txt variant="subheading">{option.title}</Txt>
                  <Txt variant="meta" style={{ marginTop: 2 }}>
                    {option.caption}
                  </Txt>
                </View>
                <View style={[styles.radio, active && styles.radioActive]}>
                  {active ? <Check size={13} color={colors.onAccent} strokeWidth={3} /> : null}
                </View>
              </PressScale>
            );
          })}
        </View>
      </Animated.View>
      </View>

      <View style={styles.footer}>
        <Button
          label={last ? "Save" : "Next"}
          variant={last ? "primary" : "white"}
          size="lg"
          full
          loading={saving}
          onPress={() => (last ? finish() : setStep(step + 1))}
        />
      </View>
    </SafeView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 16, paddingTop: 8 },
  progress: { flex: 1, flexDirection: "row", gap: 6 },
  segment: { flex: 1, height: 3, borderRadius: 2 },
  body: { flex: 1, paddingHorizontal: 20, paddingTop: 28 },
  preview: {
    marginTop: 22,
    minHeight: 96,
    padding: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    justifyContent: "center",
  },
  previewText: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 23, color: colors.text },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  optionActive: { borderColor: colors.accent, backgroundColor: "#140D08" },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: colors.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  radioActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  footer: { paddingHorizontal: 20, paddingBottom: 16, paddingTop: 8 },
});
