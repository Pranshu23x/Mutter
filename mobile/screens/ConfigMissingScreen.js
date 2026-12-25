// Shown only in a build made without the Supabase keys (EXPO_PUBLIC_SUPABASE_URL /
// EXPO_PUBLIC_SUPABASE_ANON_KEY), instead of a sign-in that can never work.
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Txt } from "../ui/components";
import { colors, radii } from "../ui/theme";

export default function ConfigMissingScreen() {
  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.body}>
        <Txt variant="kicker" style={{ color: colors.accent }}>
          Build setup
        </Txt>
        <Txt variant="title" style={{ marginTop: 12 }}>
          This build can't sign in
        </Txt>
        <Txt variant="body" style={{ marginTop: 12, color: colors.text2 }}>
          It was built without the sign-in keys. Add these to mobile/.env and build again:
        </Txt>
        <View style={styles.code}>
          <Txt variant="mono" style={{ color: colors.text }}>
            EXPO_PUBLIC_SUPABASE_URL=…{"\n"}EXPO_PUBLIC_SUPABASE_ANON_KEY=…
          </Txt>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { flex: 1, justifyContent: "center", paddingHorizontal: 24 },
  code: {
    marginTop: 18,
    padding: 16,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
});
