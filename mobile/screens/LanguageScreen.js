// The language Mutter types in. You can speak in any language; this only sets the output.
import { useMemo, useState } from "react";
import { SectionList, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArrowLeft, Check, Search } from "lucide-react-native";
import { KEYS, usePersistentState } from "../db/settings";
import { OUTPUT_LANGUAGES } from "../config/languages";
import { IconButton, Kicker, PageHeader, PressScale, Txt } from "../ui/components";
import { colors, fonts, radii } from "../ui/theme";

export default function LanguageScreen({ navigation }) {
  const [outputLanguage, setOutputLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");
  const [query, setQuery] = useState("");

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (entry) => !q || entry.name.toLowerCase().includes(q) || entry.native.toLowerCase().includes(q);
    return ["Popular", "Indian", "World"]
      .map((group) => ({ title: group, data: OUTPUT_LANGUAGES.filter((entry) => entry.group === group && match(entry)) }))
      .filter((section) => section.data.length);
  }, [query]);

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.code}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <View>
            <View style={{ paddingTop: 8 }}>
              <IconButton icon={ArrowLeft} onPress={() => navigation.goBack()} accessibilityLabel="Back" />
            </View>
            <PageHeader
              title="Writes in"
              subtitle="Talk in any language, or mix them. Mutter types in the one you pick here."
            />
            <View style={styles.search}>
              <Search size={17} color={colors.faint} strokeWidth={1.8} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search languages"
                placeholderTextColor={colors.faint}
                selectionColor={colors.accent}
                cursorColor={colors.accent}
                style={styles.searchInput}
                autoCorrect={false}
              />
            </View>
          </View>
        }
        renderSectionHeader={({ section }) => <Kicker style={{ marginTop: 22 }}>{section.title}</Kicker>}
        renderItem={({ item, index, section }) => {
          const active = item.code === outputLanguage;
          const first = index === 0;
          const last = index === section.data.length - 1;
          return (
            <PressScale
              onPress={() => setOutputLanguage(item.code)}
              haptic="select"
              scaleTo={0.985}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
            >
              <View style={[styles.row, first && styles.rowFirst, last && styles.rowLast, !first && styles.rowDivider]}>
                <View style={{ flex: 1 }}>
                  <Txt variant="label">{item.name}</Txt>
                  {item.native !== item.name ? (
                    <Txt variant="meta" style={{ marginTop: 2 }}>
                      {item.native}
                    </Txt>
                  ) : null}
                </View>
                {active ? (
                  <View style={styles.check}>
                    <Check size={13} color={colors.onAccent} strokeWidth={3} />
                  </View>
                ) : null}
              </View>
            </PressScale>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 20, paddingBottom: 60 },
  search: {
    height: 46,
    borderRadius: radii.pill,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 10,
  },
  searchInput: { flex: 1, fontFamily: fonts.regular, fontSize: 15, color: colors.text, paddingVertical: 0 },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.surface2,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: colors.line,
  },
  rowFirst: { borderTopWidth: 1, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg },
  rowLast: { borderBottomWidth: 1, borderBottomLeftRadius: radii.lg, borderBottomRightRadius: radii.lg },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineStrong },
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
});
