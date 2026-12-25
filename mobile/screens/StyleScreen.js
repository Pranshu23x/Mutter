// Styles: how Mutter writes what you say. One is active for the bubble; any old
// dictation can be re-sent in another style from its page.
import { StyleSheet, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Check, SlidersHorizontal } from "lucide-react-native";
import { SCREENS } from "../routes";
import { KEYS, usePersistentState } from "../db/settings";
import { PERSONAS, languageByCode } from "../config/languages";
import { ListBlock, PageHeader, PressScale, Reveal, Row, Screen, Txt } from "../ui/components";
import { colors, fonts, motion, radii } from "../ui/theme";

const FEEL_LABEL = {
  formal: "Formal",
  casual: "Casual",
  "very-casual": "Very casual",
  excited: "Excited",
  brief: "Brief",
};

export default function StyleScreen() {
  const navigation = useNavigation();
  const [persona, setPersona] = usePersistentState(KEYS.PERSONA, "Personal");
  const [personalization] = usePersistentState(KEYS.PERSONALIZATION, null);
  const [outputLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");

  return (
    <Screen>
      <PageHeader title="Styles" subtitle="Pick how Mutter writes. Fillers and false starts are always cleaned up." />

      <View style={{ gap: 10 }}>
        {PERSONAS.map((entry, index) => {
          const active = persona === entry.key;
          const feel = personalization?.[entry.key.toLowerCase()];
          return (
            <Reveal key={entry.key} index={index}>
              <PressScale
                onPress={() => setPersona(entry.key)}
                haptic="select"
                scaleTo={0.985}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                style={[styles.card, active && styles.cardActive]}
              >
                <View style={styles.cardHead}>
                  <View style={{ flex: 1 }}>
                    <Txt variant="heading">{entry.title}</Txt>
                    <Txt variant="small" style={{ marginTop: 2 }}>
                      {entry.caption}
                    </Txt>
                  </View>
                  <View style={[styles.radio, active && styles.radioActive]}>
                    {active ? <Check size={14} color={colors.onAccent} strokeWidth={3} /> : null}
                  </View>
                </View>
                {active ? (
                  <Animated.View entering={FadeIn.duration(motion.base)} style={styles.example}>
                    <Txt style={styles.exampleText}>{entry.example}</Txt>
                  </Animated.View>
                ) : null}
                <View style={styles.cardFoot}>
                  <Txt variant="mono" numberOfLines={1} style={{ flex: 1 }}>
                    {entry.apps.toUpperCase()}
                  </Txt>
                  {feel ? <Txt variant="mono">{(FEEL_LABEL[feel] || feel).toUpperCase()}</Txt> : null}
                </View>
              </PressScale>
            </Reveal>
          );
        })}
      </View>

      <Reveal index={5} style={{ marginTop: 24 }}>
        <ListBlock>
          <Row
            icon={SlidersHorizontal}
            title="Tune each style"
            subtitle="Formal, casual, brief… set the tone for each one"
            onPress={() => navigation.navigate(SCREENS.PERSONALIZATION)}
          />
          <Row
            title="Writes in"
            value={languageByCode(outputLanguage).name}
            onPress={() => navigation.navigate(SCREENS.LANGUAGE)}
          />
        </ListBlock>
      </Reveal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cardActive: { borderColor: colors.accent, backgroundColor: "#140D08" },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 12 },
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
  example: {
    marginTop: 14,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  exampleText: { fontFamily: fonts.regular, fontSize: 15, lineHeight: 22, color: colors.text },
  cardFoot: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14 },
});
