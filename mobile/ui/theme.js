// Mutter design tokens. Black surfaces, white text, one orange accent.
// Structure, spacing, radii and type follow the Yaps-style brief
// (mutter-work/design-ref/yaps-design-brief.md); only the colours are ours.
import { Easing } from "react-native-reanimated";

export const colors = Object.freeze({
  bg: "#000000",
  surface: "#0A0A0A",
  surface2: "#111111",
  surface3: "#181818",
  surface4: "#1F1F1F",
  line: "rgba(255,255,255,0.08)",
  lineStrong: "rgba(255,255,255,0.14)",
  text: "#FFFFFF",
  textBody: "#EDEDED",
  text2: "#A3A3A3",
  muted: "#8A8A8A",
  faint: "#737373",
  accent: "#FF6B1A",
  accentPress: "#E65F17",
  onAccent: "#000000",
  accentSoft: "rgba(255,107,26,0.12)",
  accentRing: "rgba(255,107,26,0.45)",
  danger: "#FF4D4D",
  dangerSoft: "rgba(255,77,77,0.12)",
  success: "#4B9E5C",
  scrim: "rgba(0,0,0,0.72)",
});

export const fonts = Object.freeze({
  regular: "Geist_400Regular",
  medium: "Geist_500Medium",
  semibold: "Geist_600SemiBold",
  bold: "Geist_700Bold",
  mono: "GeistMono_400Regular",
  monoMedium: "GeistMono_500Medium",
});

export const radii = Object.freeze({
  xs: 8,
  sm: 10,
  md: 12,
  lg: 16,
  xl: 20,
  card: 24,
  pill: 999,
});

export const space = (n) => n * 4;

// One curve for everything (Yaps' --ease-out), short durations.
export const motion = Object.freeze({
  ease: Easing.bezier(0.22, 1, 0.36, 1),
  fast: 150,
  base: 250,
  reveal: 500,
  stagger: 70,
});

export const type = Object.freeze({
  display: { fontFamily: fonts.semibold, fontSize: 34, lineHeight: 38, letterSpacing: -1.1, color: colors.text },
  title: { fontFamily: fonts.semibold, fontSize: 28, lineHeight: 32, letterSpacing: -0.7, color: colors.text },
  heading: { fontFamily: fonts.semibold, fontSize: 18, lineHeight: 23, letterSpacing: -0.3, color: colors.text },
  subheading: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 20, letterSpacing: -0.1, color: colors.text },
  body: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, color: colors.textBody },
  bodyLarge: { fontFamily: fonts.regular, fontSize: 17, lineHeight: 26, color: colors.textBody },
  small: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: colors.text2 },
  meta: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: colors.muted },
  label: { fontFamily: fonts.medium, fontSize: 15, lineHeight: 20, color: colors.text },
  kicker: {
    fontFamily: fonts.monoMedium,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    color: colors.faint,
  },
  mono: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 16, color: colors.faint, fontVariant: ["tabular-nums"] },
});
