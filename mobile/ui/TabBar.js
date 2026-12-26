// Bottom tabs: black bar, hairline on top, white active icon with a small orange dot.
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { House, History, Sparkles, Settings } from "lucide-react-native";
import { SCREENS } from "../routes";
import { tap } from "./components";
import { colors, fonts, motion } from "./theme";

const TABS = {
  [SCREENS.HOME]: { label: "Home", icon: House },
  [SCREENS.HISTORY]: { label: "History", icon: History },
  [SCREENS.STYLE]: { label: "Styles", icon: Sparkles },
  [SCREENS.SETTINGS]: { label: "Settings", icon: Settings },
};

function TabItem({ route, focused, onPress }) {
  const meta = TABS[route.name];
  const progress = useSharedValue(focused ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(focused ? 1 : 0, { duration: motion.base, easing: motion.ease });
  }, [focused, progress]);
  const dot = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ scale: 0.4 + progress.value * 0.6 }] }));
  const icon = useAnimatedStyle(() => ({ transform: [{ translateY: -progress.value * 1.5 }] }));
  const Icon = meta.icon;
  return (
    <Pressable
      onPress={onPress}
      style={styles.item}
      accessibilityRole="tab"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={meta.label}
    >
      <Animated.View style={[styles.iconWrap, icon, focused && styles.iconWrapActive]}>
        <Icon size={20} color={focused ? colors.text : colors.faint} strokeWidth={focused ? 2 : 1.7} />
      </Animated.View>
      <Text style={[styles.label, focused && styles.labelActive]}>{meta.label}</Text>
      <Animated.View style={[styles.dot, dot]} />
    </Pressable>
  );
}

export default function TabBar({ state, navigation }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
      {state.routes.map((route, index) => {
        const focused = state.index === index;
        return (
          <TabItem
            key={route.key}
            route={route}
            focused={focused}
            onPress={() => {
              const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
              if (!focused && !event.defaultPrevented) {
                tap("select");
                navigation.navigate(route.name);
              }
            }}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    backgroundColor: colors.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.lineStrong,
    paddingTop: 8,
    paddingHorizontal: 8,
  },
  item: { flex: 1, alignItems: "center", gap: 3 },
  iconWrap: { width: 44, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  iconWrapActive: { backgroundColor: colors.surface3 },
  label: { fontFamily: fonts.medium, fontSize: 11, color: colors.faint },
  labelActive: { color: colors.text, fontFamily: fonts.semibold },
  dot: { width: 4, height: 4, borderRadius: 2, backgroundColor: colors.accent, marginTop: 1 },
});
