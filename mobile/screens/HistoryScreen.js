// History: every dictation saved on this phone, newest first, grouped by day.
// Search, filter, play the recording, open it, or retry the ones that never sent.
import { useMemo, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, TextInput, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import { History as HistoryIcon, RotateCcw, Search, SearchX, X } from "lucide-react-native";
import { SCREENS } from "../routes";
import { KEYS, usePersistentState } from "../db/settings";
import { importPendingRecordings, syncFromAccount, useDictations, useStats } from "../db/dictations";
import { DEV_BYPASS_TOKEN, useAuth } from "../auth/AuthContext";
import { Button, Chips, EmptyState, Kicker, ListBlock, PageHeader, PressScale, Reveal, Txt } from "../ui/components";
import DictationRow, { dayLabel, useRetry } from "../ui/DictationRow";
import { colors, fonts, radii } from "../ui/theme";

const FILTERS = ["all", "failed", "starred", "Personal", "Work", "Email", "Other"];

export default function HistoryScreen() {
  const navigation = useNavigation();
  const stats = useStats();
  const retry = useRetry();
  const [filter, setFilter] = usePersistentState(KEYS.HISTORY_FILTER, "all");
  const [search, setSearch] = useState("");
  const [retryingAll, setRetryingAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { token } = useAuth();
  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([
      importPendingRecordings().catch(() => {}),
      token && token !== DEV_BYPASS_TOKEN ? syncFromAccount(token).catch(() => {}) : null,
    ]);
    setRefreshing(false);
  };
  const activeFilter = FILTERS.includes(filter) ? filter : "all";
  const items = useDictations({ search, filter: activeFilter, limit: 500 });

  const groups = useMemo(() => {
    const out = [];
    for (const item of items) {
      const day = dayLabel(item.created_at);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(item);
      else out.push({ day, items: [item] });
    }
    return out;
  }, [items]);

  const options = [
    { value: "all", label: "All" },
    { value: "failed", label: "Not sent", count: stats.failed || null },
    { value: "starred", label: "Starred" },
    { value: "Personal", label: "Personal" },
    { value: "Work", label: "Work" },
    { value: "Email", label: "Email" },
    { value: "Other", label: "Other" },
  ];

  const retryAll = async () => {
    setRetryingAll(true);
    for (const item of items.filter((entry) => entry.status === "failed")) {
      const ok = await retry(item);
      if (!ok) break;
    }
    setRetryingAll(false);
  };

  const header = (
    <View>
      <PageHeader
        title="History"
        subtitle={
          stats.total
            ? `${stats.total.toLocaleString()} dictations · ${stats.words.toLocaleString()} words · kept on this phone`
            : "Kept on this phone, with the recording"
        }
      />
      <View style={styles.search}>
        <Search size={17} color={colors.faint} strokeWidth={1.8} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search what you said"
          placeholderTextColor={colors.faint}
          selectionColor={colors.accent}
          cursorColor={colors.accent}
          style={styles.searchInput}
          returnKeyType="search"
          autoCorrect={false}
        />
        {search ? (
          <PressScale onPress={() => setSearch("")} hitSlop={10} accessibilityLabel="Clear search" haptic="select">
            <X size={16} color={colors.text2} />
          </PressScale>
        ) : null}
      </View>
      <Chips options={options} value={activeFilter} onChange={setFilter} style={styles.chips} />
      {activeFilter === "failed" && items.length > 0 ? (
        <View style={styles.retryAll}>
          <Txt variant="small" style={{ flex: 1 }}>
            These were recorded but never turned into text. The audio is safe on your phone.
          </Txt>
          <Button label="Retry all" icon={RotateCcw} variant="primary" size="sm" loading={retryingAll} onPress={retryAll} />
        </View>
      ) : null}
    </View>
  );

  const empty =
    stats.total === 0 ? (
      <EmptyState
        icon={HistoryIcon}
        title="Your history lives here"
        body="Every time you talk with the bubble, the text and the recording are saved on this phone."
      />
    ) : (
      <EmptyState
        icon={SearchX}
        title={activeFilter === "failed" ? "Everything was sent" : "Nothing found"}
        body={activeFilter === "failed" ? "No recordings are waiting to be sent." : "Try another word or filter."}
      />
    );

  return (
    <SafeAreaView style={styles.screen} edges={["top"]}>
      <FlatList
        data={groups}
        keyExtractor={(group) => group.day}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        initialNumToRender={6}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} colors={[colors.accent]} progressBackgroundColor={colors.surface3} />}
        renderItem={({ item: group, index }) => (
          <Reveal index={Math.min(index, 4)} style={{ marginTop: index === 0 ? 4 : 22 }}>
            <Kicker right={<Txt variant="mono">{group.items.length}</Txt>}>{group.day}</Kicker>
            <ListBlock>
              {group.items.map((item) => (
                <DictationRow key={item.id} item={item} onPress={() => navigation.navigate(SCREENS.DETAIL, { id: item.id })} />
              ))}
            </ListBlock>
          </Reveal>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 20, paddingBottom: 120 },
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
  chips: { marginTop: 12, marginBottom: 18, marginRight: -20 },
  retryAll: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    marginBottom: 18,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: "rgba(255,107,26,0.30)",
  },
});
