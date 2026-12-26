// Setup after sign-in, one thing per screen (Wispr Flow / Superwhisper order):
// language -> microphone -> bubble -> typing access -> try it.
// Each permission step re-checks the real state when the user comes back from
// Settings and moves on by itself once it is granted.
import { useEffect, useRef, useState } from "react";
import { AppState, Keyboard, Linking, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  SlideInRight,
  SlideOutLeft,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { ArrowRight, Check, Globe, Keyboard as KeyboardIcon, Mic, MessageCircle, PartyPopper } from "lucide-react-native";
import { useApp } from "../AppContext";
import { KEYS, usePersistentState } from "../db/settings";
import { OUTPUT_LANGUAGES, SPOKEN_LANGUAGES, languageByCode } from "../config/languages";
import SettingsGuide from "./SettingsGuide";
import { Button, Sheet, Txt, tap, SafeView } from "../ui/components";
import { Waveform } from "../ui/motion";
import { colors, fonts, motion, radii } from "../ui/theme";

const STEPS = ["language", "microphone", "overlay", "typing", "try"];

function Progress({ index }) {
  const [trackWidth, setTrackWidth] = useState(0);
  const fraction = useSharedValue((index + 1) / STEPS.length);
  useEffect(() => {
    fraction.value = withTiming((index + 1) / STEPS.length, { duration: 400, easing: motion.ease });
  }, [index, fraction]);
  const style = useAnimatedStyle(() => ({ width: fraction.value * trackWidth }));
  return (
    <View style={styles.progressTrack} onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}>
      <Animated.View style={[styles.progressFill, style]} />
    </View>
  );
}

export default function SetupScreen({ onDone, reopened = false }) {
  const app = useApp();
  const { permissions, requestMicrophone, recheckPermissions, bubble } = app;
  const isGranted = {
    language: () => false,
    microphone: () => permissions.microphone === "granted",
    overlay: () => permissions.overlay === "granted",
    typing: () => permissions.typing === "granted",
    try: () => false,
  };
  // Reopened from Home: jump to the first permission that is still off.
  const [index, setIndex] = useState(() => {
    if (!reopened) return 0;
    const first = STEPS.findIndex((key) => key !== "language" && key !== "try" && !isGranted[key]());
    return first === -1 ? STEPS.length - 1 : first;
  });
  const step = STEPS[index];
  const granted = isGranted[step]();

  const next = () => {
    Keyboard.dismiss();
    if (index >= STEPS.length - 1) onDone();
    else setIndex((i) => i + 1);
  };

  // Re-read permissions on return from Settings, and quietly every 1.5 s on a permission step.
  useEffect(() => {
    if (!["microphone", "overlay", "typing"].includes(step) || granted) return undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        recheckPermissions();
        setTimeout(recheckPermissions, 700);
      }
    });
    const timer = setInterval(() => AppState.currentState === "active" && recheckPermissions(), 1500);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [step, granted, recheckPermissions]);

  // Granted: say so for a beat, then move on.
  useEffect(() => {
    if (!granted || !["microphone", "overlay", "typing"].includes(step)) return undefined;
    tap("success");
    const timer = setTimeout(next, 650);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [granted, step]);

  // The bubble only shows over text fields once overlay + typing access are on.
  useEffect(() => {
    if (step === "try") bubble.activateBubble().catch(() => {});
  }, [step, bubble.activateBubble]);

  return (
    <SafeView style={styles.safe}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Txt variant="kicker">{`Step ${index + 1} / ${STEPS.length}`}</Txt>
          {step !== "language" ? (
            <Button label={step === "try" ? "Finish" : "Skip"} variant="ghost" size="sm" onPress={next} />
          ) : (
            <View style={{ height: 36 }} />
          )}
        </View>
        <Progress index={index} />
      </View>

      {/* A plain flex box owns the space under the header; each step slides in
          inside it (absolute fill), so old and new steps can overlap mid-transition. */}
      <View style={{ flex: 1 }}>
      <Animated.View
        key={step}
        entering={SlideInRight.duration(320).easing(motion.ease)}
        exiting={SlideOutLeft.duration(200)}
        style={StyleSheet.absoluteFill}
      >
        {step === "language" ? <LanguageStep onNext={next} /> : null}
        {step === "microphone" ? (
          <PermissionStep
            icon={Mic}
            title="Let Mutter hear you"
            body="The microphone is only on while you dictate: from the tap on the bubble until you tap ✓."
            guide={permissions.microphone === "blocked" ? "microphoneSettings" : "microphone"}
            hint={permissions.microphone === "blocked" ? "Tap Permissions › Microphone › Allow only while using the app." : "Tap “While using the app”."}
            granted={granted}
            cta={permissions.microphone === "blocked" ? "Open settings" : "Allow microphone"}
            onAllow={requestMicrophone}
            visual={<Waveform active={granted} bars={28} height={44} />}
          />
        ) : null}
        {step === "overlay" ? (
          <PermissionStep
            icon={MessageCircle}
            title="Put the bubble on top"
            body="The Mutter bubble appears next to the keyboard in any app. Tap it to talk."
            guide="overlay"
            hint="Find Mutter in the list, switch it on, then come back."
            granted={granted}
            cta="Open settings"
            onAllow={() => bubble.enableOverlay()}
          />
        ) : null}
        {step === "typing" ? (
          <PermissionStep
            icon={KeyboardIcon}
            title="Let Mutter type for you"
            body="Used only to show the bubble when you're typing and to put your words into that text box. Mutter never reads your screen."
            guide="accessibility"
            hint="Open Downloaded apps › Mutter, switch on Use Mutter, then Allow."
            granted={granted}
            cta="Open settings"
            onAllow={() => bubble.requestTextInputPermission()}
            extra={
              bubble.needsRestrictedUnlock ? (
                <Button
                  label="Toggle greyed out? Allow restricted settings"
                  variant="ghost"
                  size="sm"
                  onPress={() => Linking.openSettings().catch(() => {})}
                />
              ) : null
            }
          />
        ) : null}
        {step === "try" ? <TryStep onDone={onDone} permissionsReady={app.permissionsReady} /> : null}
      </Animated.View>
      </View>
    </SafeView>
  );
}

function StepHead({ icon: Icon, title, body }) {
  return (
    <View>
      <View style={styles.stepIcon}>
        <Icon size={22} color={colors.text} strokeWidth={1.8} />
      </View>
      <Txt variant="title" style={styles.stepTitle}>{title}</Txt>
      <Txt variant="body" style={styles.stepBody}>{body}</Txt>
    </View>
  );
}

function PermissionStep({ icon, title, body, guide, hint, granted, cta, onAllow, visual, extra }) {
  const [tried, setTried] = useState(false);
  return (
    <View style={styles.stepWrap}>
      <ScrollView contentContainerStyle={styles.stepScroll} showsVerticalScrollIndicator={false}>
        <StepHead icon={icon} title={title} body={body} />
        <View style={styles.guideCard}>
          {visual ? <View style={styles.visual}>{visual}</View> : null}
          <SettingsGuide guide={guide} />
          <Txt variant="small" style={{ marginTop: 12 }}>{hint}</Txt>
        </View>
        {tried && !granted ? (
          <Animated.View entering={FadeIn}>
            <Txt variant="small" style={styles.notYet}>Not on yet. Tap below to open it again.</Txt>
          </Animated.View>
        ) : null}
      </ScrollView>
      <View style={styles.stepFooter}>
        {granted ? (
          <Animated.View entering={FadeIn.duration(180)} style={styles.grantedPill}>
            <Check size={18} color={colors.onAccent} strokeWidth={2.4} />
            <Txt variant="label" style={{ color: colors.onAccent, fontFamily: fonts.semibold }}>Allowed</Txt>
          </Animated.View>
        ) : (
          <Button
            label={cta}
            variant="primary"
            size="lg"
            full
            onPress={() => {
              setTried(true);
              onAllow();
            }}
          />
        )}
        {extra}
      </View>
    </View>
  );
}

function LanguageStep({ onNext }) {
  const [language, setLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");
  const [moreOpen, setMoreOpen] = useState(false);
  const top = ["en", "hinglish", "hi"];
  const current = languageByCode(language);
  const shown = top.includes(language) ? top : [...top, language];
  return (
    <View style={styles.stepWrap}>
      <ScrollView contentContainerStyle={styles.stepScroll} showsVerticalScrollIndicator={false}>
        <StepHead icon={Globe} title="Speak any language" body="Mutter understands 22 Indian languages and English, even mixed in one sentence. Pick the language it should write in." />
        <View style={styles.spokenRow}>
          {SPOKEN_LANGUAGES.slice(0, 10).map((name, i) => (
            <Animated.View key={name} entering={FadeInDown.delay(i * 40).duration(300)} style={styles.spokenChip}>
              <Txt variant="small" style={{ color: colors.text2 }}>{name}</Txt>
            </Animated.View>
          ))}
          <View style={styles.spokenChip}>
            <Txt variant="small" style={{ color: colors.faint }}>+12 more</Txt>
          </View>
        </View>
        <Txt variant="kicker" style={{ marginTop: 26, marginBottom: 10 }}>Write my messages in</Txt>
        <View style={{ gap: 10 }}>
          {shown.map((code) => {
            const item = languageByCode(code);
            const active = code === language;
            return (
              <Pressable
                key={code}
                onPress={() => {
                  tap("select");
                  setLanguage(code);
                }}
                style={[styles.langCard, active && styles.langCardActive]}
              >
                <View style={{ flex: 1 }}>
                  <Txt variant="subheading">{item.native}</Txt>
                  <Txt variant="meta" style={{ marginTop: 2 }}>
                    {code === "en" ? "Clean English from any language you speak" : code === "hinglish" ? "Hindi + English in Roman letters" : item.name}
                  </Txt>
                </View>
                <View style={[styles.radio, active && styles.radioActive]}>
                  {active ? <Check size={13} color={colors.onAccent} strokeWidth={3} /> : null}
                </View>
              </Pressable>
            );
          })}
          <Button label={`More languages (${OUTPUT_LANGUAGES.length})`} variant="quiet" onPress={() => setMoreOpen(true)} />
        </View>
      </ScrollView>
      <View style={styles.stepFooter}>
        <Button label={`Continue in ${current.name}`} variant="primary" size="lg" full iconRight={ArrowRight} onPress={onNext} />
      </View>
      <Sheet visible={moreOpen} onClose={() => setMoreOpen(false)} title="Write in">
        <ScrollView style={{ maxHeight: 420 }}>
          {OUTPUT_LANGUAGES.map((item) => (
            <Pressable
              key={item.code}
              onPress={() => {
                tap("select");
                setLanguage(item.code);
                setMoreOpen(false);
              }}
              style={styles.sheetRow}
            >
              <View style={{ flex: 1 }}>
                <Txt variant="label">{item.native}</Txt>
                <Txt variant="meta">{item.name}</Txt>
              </View>
              {item.code === language ? <Check size={18} color={colors.accent} strokeWidth={2.4} /> : null}
            </Pressable>
          ))}
        </ScrollView>
      </Sheet>
    </View>
  );
}

function TryStep({ onDone, permissionsReady }) {
  const [text, setText] = useState("");
  const input = useRef(null);
  const success = text.trim().split(/\s+/).filter(Boolean).length >= 2;
  useEffect(() => {
    if (success) tap("success");
  }, [success]);
  return (
    <View style={styles.stepWrap}>
      <ScrollView contentContainerStyle={styles.stepScroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {success ? (
          <Animated.View entering={FadeInDown.duration(motion.reveal).easing(motion.ease)}>
            <View style={[styles.stepIcon, { backgroundColor: colors.accent, borderColor: colors.accent }]}>
              <PartyPopper size={22} color={colors.onAccent} strokeWidth={1.8} />
            </View>
            <Txt variant="title" style={styles.stepTitle}>That's it.</Txt>
            <Txt variant="body" style={styles.stepBody}>
              Tap the bubble in any app, talk, and tap ✓. Everything you say is saved in History with its recording.
            </Txt>
          </Animated.View>
        ) : (
          <StepHead
            icon={Mic}
            title="Try it here"
            body={
              permissionsReady
                ? "Tap the box below. When the bubble appears next to the keyboard, tap it, say a sentence, then tap ✓."
                : "Some permissions are still off, so the bubble can't appear yet. You can finish setup any time from Home."
            }
          />
        )}
        <Pressable onPress={() => input.current?.focus()} style={[styles.tryBox, success && styles.tryBoxDone]}>
          <Txt variant="kicker" style={{ marginBottom: 8, color: success ? colors.accent : colors.faint }}>
            {success ? "Mutter wrote" : "Your message"}
          </Txt>
          <TextInput
            ref={input}
            value={text}
            onChangeText={setText}
            placeholder="Tap here, then tap the bubble"
            placeholderTextColor={colors.faint}
            multiline
            style={styles.tryInput}
            selectionColor={colors.accent}
          />
        </Pressable>
      </ScrollView>
      <View style={styles.stepFooter}>
        <Button
          label={success ? "Start using Mutter" : "Finish"}
          variant={success ? "primary" : "quiet"}
          size="lg"
          full
          onPress={() => {
            Keyboard.dismiss();
            onDone();
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { paddingHorizontal: 20, paddingTop: 8 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 40 },
  progressTrack: { height: 2, backgroundColor: colors.surface3, borderRadius: 1, overflow: "hidden", marginTop: 6 },
  progressFill: { height: 2, backgroundColor: colors.accent },
  stepWrap: { flex: 1 },
  stepScroll: { paddingHorizontal: 20, paddingTop: 28, paddingBottom: 24 },
  stepIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
  },
  stepTitle: { fontSize: 30, lineHeight: 34, letterSpacing: -0.9 },
  stepBody: { marginTop: 10, color: colors.text2 },
  guideCard: {
    marginTop: 26,
    backgroundColor: colors.surface2,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 16,
  },
  visual: { alignItems: "center", paddingVertical: 10, marginBottom: 12 },
  notYet: { marginTop: 14, color: colors.accent },
  stepFooter: { paddingHorizontal: 20, paddingBottom: 16, gap: 6 },
  grantedPill: {
    height: 52,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  spokenRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 22 },
  spokenChip: {
    paddingHorizontal: 12,
    height: 32,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    justifyContent: "center",
  },
  langCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  langCardActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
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
  sheetRow: { flexDirection: "row", alignItems: "center", paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  tryBox: {
    marginTop: 26,
    minHeight: 150,
    backgroundColor: colors.surface2,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 18,
  },
  tryBoxDone: { borderColor: colors.accentRing },
  tryInput: { fontFamily: fonts.medium, fontSize: 19, lineHeight: 27, color: colors.text, minHeight: 80, textAlignVertical: "top", padding: 0 },
});
