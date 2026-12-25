// First run: an opening with a live demo of what Mutter does, then sign-in.
import { useEffect, useState } from "react";
import { Image, Linking, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, LinearTransition } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArrowLeft, ArrowRight, Lock, Smartphone } from "lucide-react-native";
import { useAuth } from "../auth/AuthContext";
import GoogleGlyph from "../components/GoogleGlyph";
import { API_BASE_URL } from "../api.config";
import { Button, IconButton, Kicker, Txt } from "../ui/components";
import { DictationPill, WordReveal } from "../ui/motion";
import { colors, motion, radii } from "../ui/theme";

// Real behaviour of the cleanup step: fillers and self-corrections go, meaning stays.
const DEMOS = [
  {
    say: [
      { text: "Kal ka, no wait,", struck: true },
      { text: "parso ka report ready hai, bas ek baar check kar lena please" },
    ],
    write: "The report for the day after tomorrow is ready. Please check it once.",
    seconds: 6,
  },
  {
    say: [
      { text: "मुझे थोड़ा late होगा, traffic बहुत है," },
      { text: "um, like", struck: true },
      { text: "twenty minutes" },
    ],
    write: "I'll be a little late, the traffic is really bad. About twenty minutes.",
    seconds: 5,
  },
  {
    say: [{ text: "இன்னைக்கு meeting கொஞ்சம் long ஆகிடுச்சு, I'll call you in ten minutes" }],
    write: "The meeting ran long today. I'll call you in ten minutes.",
    seconds: 4,
  },
];

function useDemo() {
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState("recording"); // recording -> processing -> done
  const [seconds, setSeconds] = useState(0);
  const demo = DEMOS[index];

  useEffect(() => {
    let alive = true;
    const timers = [];
    setPhase("recording");
    setSeconds(0);
    const words = demo.say.reduce((n, part) => n + part.text.split(/\s+/).length, 0);
    const speakMs = Math.max(2400, words * 90 + 900);
    const tick = setInterval(() => alive && setSeconds((s) => Math.min(s + 1, demo.seconds)), Math.max(350, speakMs / demo.seconds));
    timers.push(setTimeout(() => alive && setPhase("processing"), speakMs));
    timers.push(setTimeout(() => alive && setPhase("done"), speakMs + 1300));
    timers.push(setTimeout(() => alive && setIndex((i) => (i + 1) % DEMOS.length), speakMs + 1300 + 3600));
    return () => {
      alive = false;
      clearInterval(tick);
      timers.forEach(clearTimeout);
    };
  }, [index, demo]);

  return { demo, phase, seconds, index };
}

function DemoCard() {
  const { demo, phase, seconds, index } = useDemo();
  return (
    <Animated.View entering={FadeInDown.duration(motion.reveal).delay(200).easing(motion.ease)} style={styles.demo}>
      <View style={styles.demoTop}>
        <Txt variant="kicker">You say</Txt>
        <DictationPill state={phase === "done" ? "idle" : phase} seconds={seconds} style={styles.demoPill} />
      </View>
      <View style={styles.demoSay}>
        <WordReveal key={`say-${index}`} segments={demo.say} step={85} dim wordStyle={styles.demoWord} />
      </View>
      <View style={styles.hairline} />
      <Txt variant="kicker" style={{ color: phase === "done" ? colors.accent : colors.faint }}>
        Mutter writes
      </Txt>
      <View style={styles.demoWrite}>
        {phase === "done" ? (
          <WordReveal key={`write-${index}`} text={demo.write} step={45} />
        ) : (
          <Animated.View entering={FadeIn} exiting={FadeOut} style={styles.skeletonWrap}>
            <View style={[styles.skeleton, { width: "86%" }]} />
            <View style={[styles.skeleton, { width: "58%" }]} />
          </Animated.View>
        )}
      </View>
    </Animated.View>
  );
}

export default function WelcomeScreen({ startAtSignIn = false, onSeen }) {
  const [step, setStep] = useState(startAtSignIn ? "signin" : "intro");
  const { signInWithGoogle, bypassLoginForTesting } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const signIn = async () => {
    setBusy(true);
    setError("");
    try {
      await signInWithGoogle();
    } catch (err) {
      const message = err?.message || "";
      if (!/cancel/i.test(message)) setError("Couldn't sign in with Google. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  if (step === "intro") {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.introTop}>
          <Image source={require("../assets/mutter-branding.png")} style={styles.brand} resizeMode="contain" />
          <Button
            label="Sign in"
            variant="ghost"
            size="sm"
            onPress={() => {
              onSeen?.();
              setStep("signin");
            }}
          />
        </View>

        <View style={styles.introBody}>
          <Animated.View entering={FadeInDown.duration(motion.reveal).easing(motion.ease)}>
            <Txt variant="kicker" style={{ marginBottom: 14 }}>Voice typing for every app</Txt>
            <Txt variant="display" style={styles.headline}>
              Say it messy.{"\n"}Send it clean<Txt variant="display" style={{ color: colors.accent }}>.</Txt>
            </Txt>
            <Txt variant="body" style={styles.lede}>
              Talk in Hindi, Tamil, Hinglish or English. Mutter types clean, ready-to-send text into any app.
            </Txt>
          </Animated.View>
          <DemoCard />
        </View>

        <Animated.View entering={FadeInDown.duration(motion.reveal).delay(350).easing(motion.ease)} style={styles.footer}>
          <Button
            label="Get started"
            variant="primary"
            size="lg"
            full
            iconRight={ArrowRight}
            onPress={() => {
              onSeen?.();
              setStep("signin");
            }}
          />
        </Animated.View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <Animated.View entering={FadeIn.duration(motion.base)} style={{ flex: 1 }}>
        <View style={styles.introTop}>
          <IconButton icon={ArrowLeft} onPress={() => setStep("intro")} accessibilityLabel="Back" />
        </View>
        <View style={styles.signInBody}>
          <Txt variant="kicker" style={{ marginBottom: 14 }}>Create your account</Txt>
          <Txt variant="title" style={{ fontSize: 32, lineHeight: 36, letterSpacing: -1 }}>
            One account.{"\n"}Your words stay yours.
          </Txt>
          <View style={styles.points}>
            <Point icon={Smartphone} title="History lives on this phone" body="Every dictation and its recording is saved here, so you can replay or retry it any time." />
            <Point icon={Lock} title="Never used for training" body="Your voice is only used to write your text." />
          </View>
        </View>
        <Animated.View layout={LinearTransition} style={styles.footer}>
          {error ? (
            <Animated.View entering={FadeIn}>
              <Txt variant="small" style={styles.error}>{error}</Txt>
            </Animated.View>
          ) : null}
          <Button
            label="Continue with Google"
            variant="white"
            size="lg"
            full
            loading={busy}
            icon={() => <GoogleGlyph size={18} />}
            onPress={signIn}
          />
          {__DEV__ ? (
            <Button label="Skip sign-in (dev build)" variant="ghost" size="sm" onPress={bypassLoginForTesting} style={{ marginTop: 8 }} />
          ) : null}
          <Txt variant="meta" style={styles.legal}>
            By continuing you agree to Mutter's{" "}
            <Txt variant="meta" style={styles.link} onPress={() => Linking.openURL(`${API_BASE_URL}/privacy`).catch(() => {})}>
              Privacy Policy
            </Txt>
            .
          </Txt>
        </Animated.View>
      </Animated.View>
    </SafeAreaView>
  );
}

function Point({ icon: Icon, title, body }) {
  return (
    <View style={styles.point}>
      <View style={styles.pointIcon}>
        <Icon size={17} color={colors.text} strokeWidth={1.8} />
      </View>
      <View style={{ flex: 1 }}>
        <Txt variant="subheading">{title}</Txt>
        <Txt variant="small" style={{ marginTop: 3 }}>{body}</Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  introTop: { height: 56, paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  brand: { width: 104, height: 24, tintColor: colors.text },
  introBody: { flex: 1, paddingHorizontal: 20, paddingTop: 18, justifyContent: "center" },
  headline: { fontSize: 40, lineHeight: 42, letterSpacing: -1.6 },
  lede: { marginTop: 14, color: colors.text2, maxWidth: 340 },
  demo: {
    marginTop: 28,
    backgroundColor: colors.surface2,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 18,
  },
  demoTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 52 },
  demoPill: { marginRight: -6 },
  demoSay: { minHeight: 84, marginTop: 6 },
  demoWord: {},
  demoWrite: { minHeight: 64, marginTop: 10 },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: colors.lineStrong, marginVertical: 14 },
  skeletonWrap: { gap: 10, paddingTop: 6 },
  skeleton: { height: 11, borderRadius: 6, backgroundColor: "rgba(238,238,241,0.08)" },
  footer: { paddingHorizontal: 20, paddingBottom: 16, paddingTop: 8 },
  signInBody: { flex: 1, paddingHorizontal: 20, paddingTop: 36 },
  points: { marginTop: 32, gap: 18 },
  point: { flexDirection: "row", gap: 14 },
  pointIcon: {
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  error: { color: colors.danger, marginBottom: 12, textAlign: "center" },
  legal: { textAlign: "center", marginTop: 14 },
  link: { color: colors.text, textDecorationLine: "underline" },
});
