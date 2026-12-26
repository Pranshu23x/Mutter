// Shared building blocks. Rules: every button is a pill; lists are one rounded block
// with hairline rows; depth comes from surface steps, not shadows; orange only on the
// screen's main action and on live state.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { ChevronRight } from "lucide-react-native";
import { colors, fonts, motion, radii, type } from "./theme";

export const Txt = ({ variant = "body", style, children, ...rest }) => (
  <Text {...rest} style={[type[variant], style]}>
    {children}
  </Text>
);

export function tap(kind = "light") {
  if (kind === "select") Haptics.selectionAsync().catch(() => {});
  else if (kind === "success") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  else if (kind === "warn") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  else Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

// Pressable that dips to 97 % while held (120 ms), like every Yaps control.
export function PressScale({ onPress, disabled, style, children, haptic = "light", scaleTo = 0.97, ...rest }) {
  const scale = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Pressable
      {...rest}
      disabled={disabled}
      onPressIn={() => {
        scale.value = withTiming(scaleTo, { duration: 120, easing: motion.ease });
      }}
      onPressOut={() => {
        scale.value = withSpring(1, { damping: 16, stiffness: 260 });
      }}
      onPress={(event) => {
        if (haptic) tap(haptic);
        onPress?.(event);
      }}
    >
      <Animated.View style={[animated, style]}>{children}</Animated.View>
    </Pressable>
  );
}

const BUTTON_SIZES = {
  lg: { height: 52, paddingHorizontal: 24, fontSize: 16, icon: 18 },
  md: { height: 44, paddingHorizontal: 18, fontSize: 15, icon: 17 },
  sm: { height: 36, paddingHorizontal: 14, fontSize: 14, icon: 15 },
};

// variant: primary (orange, black text) | white | quiet (#151515 + hairline) | ghost | danger
export function Button({
  label,
  onPress,
  variant = "quiet",
  size = "md",
  icon: Icon,
  iconRight: IconRight,
  loading = false,
  disabled = false,
  full = false,
  style,
  accessibilityLabel,
}) {
  const dims = BUTTON_SIZES[size];
  const palette = {
    primary: { bg: colors.accent, fg: colors.onAccent, border: "transparent" },
    white: { bg: colors.text, fg: colors.onAccent, border: "transparent" },
    quiet: { bg: "#151515", fg: colors.text, border: "rgba(255,255,255,0.10)" },
    ghost: { bg: "transparent", fg: colors.text2, border: "transparent" },
    danger: { bg: colors.dangerSoft, fg: colors.danger, border: "rgba(255,77,77,0.25)" },
  }[variant];
  return (
    <PressScale
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      style={[
        styles.button,
        {
          height: dims.height,
          paddingHorizontal: dims.paddingHorizontal,
          backgroundColor: palette.bg,
          borderColor: palette.border,
          opacity: disabled ? 0.4 : 1,
        },
        full && styles.full,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={palette.fg} size="small" />
      ) : (
        <>
          {Icon ? <Icon size={dims.icon} color={palette.fg} strokeWidth={1.9} /> : null}
          {label ? (
            <Text style={[styles.buttonText, { color: palette.fg, fontSize: dims.fontSize }]} numberOfLines={1}>
              {label}
            </Text>
          ) : null}
          {IconRight ? <IconRight size={dims.icon} color={palette.fg} strokeWidth={1.9} /> : null}
        </>
      )}
    </PressScale>
  );
}

export function IconButton({ icon: Icon, onPress, size = 40, color = colors.text, active = false, accessibilityLabel, style }) {
  return (
    <PressScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={6}
      style={[
        styles.iconButton,
        { width: size, height: size, borderRadius: size / 2 },
        active && { backgroundColor: colors.surface3, borderColor: colors.lineStrong },
        style,
      ]}
    >
      <Icon size={Math.round(size * 0.45)} color={color} strokeWidth={1.8} />
    </PressScale>
  );
}

export const Card = ({ style, children, padded = true }) => (
  <View style={[styles.card, padded && styles.cardPad, style]}>{children}</View>
);

export const Kicker = ({ children, style, right }) => (
  <View style={[styles.kickerRow, style]}>
    <Txt variant="kicker">{children}</Txt>
    {right ? <View style={styles.kickerLine} /> : null}
    {right}
  </View>
);

// One rounded block, hairlines between rows.
export function ListBlock({ children, style }) {
  const items = (Array.isArray(children) ? children : [children]).flat().filter(Boolean);
  return (
    <View style={[styles.block, style]}>
      {items.map((child, index) => (
        <View key={child.key ?? index}>
          {index > 0 ? <View style={styles.hairline} /> : null}
          {child}
        </View>
      ))}
    </View>
  );
}

export function Row({ icon: Icon, title, subtitle, value, right, onPress, chevron = Boolean(onPress), destructive = false, disabled }) {
  const content = (
    <View style={[styles.row, disabled && { opacity: 0.45 }]}>
      {Icon ? (
        <View style={styles.rowIcon}>
          <Icon size={17} color={destructive ? colors.danger : colors.text} strokeWidth={1.8} />
        </View>
      ) : null}
      <View style={styles.rowText}>
        <Txt variant="label" style={destructive && { color: colors.danger }} numberOfLines={1}>
          {title}
        </Txt>
        {subtitle ? (
          <Txt variant="meta" numberOfLines={2} style={{ marginTop: 2 }}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
      {value ? (
        <Txt variant="meta" style={styles.rowValue} numberOfLines={1}>
          {value}
        </Txt>
      ) : null}
      {right}
      {chevron ? <ChevronRight size={16} color={colors.faint} strokeWidth={1.8} /> : null}
    </View>
  );
  if (!onPress) return content;
  return (
    <PressScale onPress={onPress} disabled={disabled} scaleTo={0.985} haptic="select" accessibilityRole="button">
      {content}
    </PressScale>
  );
}

export function Toggle({ value, onChange, disabled }) {
  const progress = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(value ? 1 : 0, { duration: 180, easing: motion.ease });
  }, [value, progress]);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * 18 }] }));
  const track = useAnimatedStyle(() => ({
    backgroundColor: progress.value > 0.5 ? colors.accent : colors.surface4,
  }));
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => {
        tap("select");
        onChange?.(!value);
      }}
      hitSlop={8}
    >
      <Animated.View style={[styles.toggle, track, disabled && { opacity: 0.4 }]}>
        <Animated.View style={[styles.toggleKnob, knob]} />
      </Animated.View>
    </Pressable>
  );
}

// Hairline box, active segment filled white 10 %.
export function Segmented({ options, value, onChange, style }) {
  return (
    <View style={[styles.segmented, style]}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            onPress={() => {
              tap("select");
              onChange(option.value);
            }}
            style={[styles.segment, active && styles.segmentActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.segmentText, active && styles.segmentTextActive]} numberOfLines={1}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Chips({ options, value, onChange, style }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={style}
      contentContainerStyle={{ gap: 8, paddingRight: 20 }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => {
              tap("select");
              onChange(option.value);
            }}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>
              {option.label}
              {option.count != null ? <Text style={styles.chipCount}>{`  ${option.count}`}</Text> : null}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

// A plain View padded by the safe-area insets. Used instead of the native
// SafeAreaView, which on this React Native version laid a screen's first child out
// over the next one (setup header and content overlapped).
export function SafeView({ edges = ["top", "bottom", "left", "right"], style, children }) {
  const insets = useSafeAreaInsets();
  const pad = {
    paddingTop: edges.includes("top") ? insets.top : 0,
    paddingBottom: edges.includes("bottom") ? insets.bottom : 0,
    paddingLeft: edges.includes("left") ? insets.left : 0,
    paddingRight: edges.includes("right") ? insets.right : 0,
  };
  return <View style={[styles.screen, style, pad]}>{children}</View>;
}

export function Screen({ children, scroll = true, edges = ["top"], contentStyle, refreshControl, keyboardShouldPersistTaps }) {
  return (
    <SafeView edges={edges}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={[styles.screenContent, contentStyle]}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps || "handled"}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1 }, contentStyle]}>{children}</View>
      )}
    </SafeView>
  );
}

export function PageHeader({ title, subtitle, right, back, kicker }) {
  return (
    <Animated.View entering={FadeIn.duration(motion.base)} style={styles.pageHeader}>
      {back}
      <View style={styles.pageHeaderRow}>
        <View style={{ flex: 1 }}>
          {kicker ? <Txt variant="kicker" style={{ marginBottom: 8 }}>{kicker}</Txt> : null}
          <Txt variant="title">{title}</Txt>
          {subtitle ? <Txt variant="small" style={{ marginTop: 6 }}>{subtitle}</Txt> : null}
        </View>
        {right}
      </View>
    </Animated.View>
  );
}

// Fades and rises children in, staggered (Yaps' 8px / 500ms reveal).
export const Reveal = ({ index = 0, children, style }) => (
  <Animated.View
    entering={FadeInDown.duration(motion.reveal).delay(index * motion.stagger).easing(motion.ease).withInitialValues({ transform: [{ translateY: 8 }] })}
    style={style}
  >
    {children}
  </Animated.View>
);

export function EmptyState({ icon: Icon, title, body, action }) {
  return (
    <View style={styles.empty}>
      {Icon ? (
        <View style={styles.emptyIcon}>
          <Icon size={22} color={colors.text} strokeWidth={1.7} />
        </View>
      ) : null}
      <Txt variant="heading" style={{ textAlign: "center" }}>{title}</Txt>
      {body ? <Txt variant="small" style={{ textAlign: "center", marginTop: 6, maxWidth: 280 }}>{body}</Txt> : null}
      {action ? <View style={{ marginTop: 18 }}>{action}</View> : null}
    </View>
  );
}

// Bottom sheet: scrim fades 180 ms, panel rises.
export function Sheet({ visible, onClose, title, children }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      {visible ? (
        <View style={StyleSheet.absoluteFill}>
          <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)} style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}>
            <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
          </Animated.View>
          <Animated.View
            entering={FadeInDown.duration(320).easing(motion.ease).withInitialValues({ transform: [{ translateY: 40 }] })}
            style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}
          >
            <View style={styles.sheetHandle} />
            {title ? <Txt variant="heading" style={{ marginBottom: 14 }}>{title}</Txt> : null}
            {children}
          </Animated.View>
        </View>
      ) : null}
    </Modal>
  );
}

// ---- toast ("Copied") ----
const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }) {
  const [message, setMessage] = useState(null);
  const timer = useRef(null);
  const insets = useSafeAreaInsets();
  const show = useCallback((text) => {
    clearTimeout(timer.current);
    setMessage({ text, id: Date.now() });
    timer.current = setTimeout(() => setMessage(null), 1800);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      {message ? (
        <Animated.View
          key={message.id}
          pointerEvents="none"
          entering={FadeInDown.duration(220).easing(motion.ease)}
          exiting={FadeOut.duration(160)}
          style={[styles.toast, { bottom: insets.bottom + 96 }]}
        >
          <Text style={styles.toastText}>{message.text}</Text>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  button: {
    borderRadius: radii.pill,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  full: { alignSelf: "stretch" },
  buttonText: { fontFamily: fonts.semibold, letterSpacing: -0.1 },
  iconButton: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  card: {
    backgroundColor: colors.surface2,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cardPad: { padding: 18 },
  kickerRow: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 },
  kickerLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  block: {
    backgroundColor: colors.surface2,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
  },
  hairline: { height: StyleSheet.hairlineWidth, backgroundColor: colors.lineStrong, marginLeft: 16 },
  row: { minHeight: 54, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    backgroundColor: colors.surface3,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: { flex: 1 },
  rowValue: { maxWidth: 150, textAlign: "right" },
  toggle: { width: 42, height: 24, borderRadius: 12, padding: 3, justifyContent: "center" },
  toggleKnob: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.text },
  segmented: {
    flexDirection: "row",
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    padding: 3,
    backgroundColor: colors.surface,
  },
  segment: { flex: 1, height: 32, borderRadius: 7, alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  segmentActive: { backgroundColor: "rgba(245,245,248,0.10)" },
  segmentText: { fontFamily: fonts.medium, fontSize: 13.5, color: colors.muted },
  segmentTextActive: { color: colors.text, fontFamily: fonts.semibold },
  chip: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    justifyContent: "center",
  },
  chipActive: { backgroundColor: colors.text, borderColor: colors.text },
  chipText: { fontFamily: fonts.medium, fontSize: 13.5, color: colors.text2 },
  chipTextActive: { color: colors.onAccent, fontFamily: fonts.semibold },
  chipCount: { fontFamily: fonts.mono, fontSize: 12 },
  screen: { flex: 1, backgroundColor: colors.bg },
  screenContent: { paddingHorizontal: 20, paddingBottom: 120 },
  pageHeader: { paddingTop: 12, paddingBottom: 18 },
  pageHeaderRow: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  empty: { alignItems: "center", paddingVertical: 48, paddingHorizontal: 24 },
  emptyIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "#0F0F0F",
    borderTopLeftRadius: radii.card,
    borderTopRightRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 20,
    paddingTop: 10,
  },
  sheetHandle: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, backgroundColor: colors.lineStrong, marginBottom: 16 },
  toast: {
    position: "absolute",
    alignSelf: "center",
    backgroundColor: colors.text,
    borderRadius: radii.pill,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  toastText: { fontFamily: fonts.semibold, fontSize: 14, color: colors.onAccent },
});
