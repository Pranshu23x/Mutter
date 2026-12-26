// Mutter: speak in your language, send it in clean text.
// App shell: fonts, providers, the on-device database, first-run flow, and the main tabs.
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, PermissionsAndroid, Platform, StyleSheet, View, ActivityIndicator, Linking } from "react-native";
import { NavigationContainer, DarkTheme, createNavigationContainerRef } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
import {
  Geist_400Regular,
  Geist_500Medium,
  Geist_600SemiBold,
  Geist_700Bold,
} from "@expo-google-fonts/geist";
import { GeistMono_400Regular, GeistMono_500Medium } from "@expo-google-fonts/geist-mono";
import { SCREENS } from "./routes";
import { API_BASE_URL } from "./api.config";
import { useFloatingBubbleController } from "./bubble";
import { AuthProvider, DEV_BYPASS_TOKEN, useAuth } from "./auth/AuthContext";
import { PlanProvider } from "./auth/PlanContext";
import { UsageProvider } from "./auth/UsageContext";
import { getDb } from "./db/database";
import { migrateFromAsyncStorage } from "./db/migrate";
import { KEYS, usePersistentState } from "./db/settings";
import { importPendingRecordings, recoverInterruptedRetries, syncFromAccount } from "./db/dictations";
import { ToastProvider } from "./ui/components";
import { PlayerProvider } from "./ui/player";
import { colors } from "./ui/theme";
import TabBar from "./ui/TabBar";
import { AppContext } from "./AppContext";
import WelcomeScreen from "./screens/WelcomeScreen";
import SetupScreen from "./screens/SetupScreen";
import ConfigMissingScreen from "./screens/ConfigMissingScreen";
import HomeScreen from "./screens/HomeScreen";
import HistoryScreen from "./screens/HistoryScreen";
import DictationScreen from "./screens/DictationScreen";
import StyleScreen from "./screens/StyleScreen";
import SettingsScreen from "./screens/SettingsScreen";
import AccountScreen from "./screens/AccountScreen";
import PersonalizationScreen from "./screens/PersonalizationScreen";
import AgentScreen from "./screens/AgentScreen";
import LanguageScreen from "./screens/LanguageScreen";

// Open the database (and run migrations) before the first render, so every screen can
// read saved state synchronously.
getDb();
migrateFromAsyncStorage();
recoverInterruptedRetries();

const RootStack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
export const navigationRef = createNavigationContainerRef();

const navTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg, border: colors.line, primary: colors.accent, text: colors.text },
};

export default function App() {
  const [fontsLoaded] = useFonts({
    Geist_400Regular,
    Geist_500Medium,
    Geist_600SemiBold,
    Geist_700Bold,
    GeistMono_400Regular,
    GeistMono_500Medium,
  });

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        {fontsLoaded ? (
          <AuthProvider>
            <PlanProvider>
              <UsageProvider>
                <ToastProvider>
                  <PlayerProvider>
                    <AppShell />
                  </PlayerProvider>
                </ToastProvider>
              </UsageProvider>
            </PlanProvider>
          </AuthProvider>
        ) : (
          <View style={styles.root} />
        )}
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function AppShell() {
  const { token, loading, isSupabaseConfigured } = useAuth();
  const bubble = useFloatingBubbleController();
  const [persona] = usePersistentState(KEYS.PERSONA, "Personal");
  const [outputLanguage] = usePersistentState(KEYS.OUTPUT_LANGUAGE, "en");
  const [welcomeSeen, setWelcomeSeen] = usePersistentState(KEYS.WELCOME_SEEN, false);
  const [setupDone, setSetupDone] = usePersistentState(KEYS.SETUP_DONE, false);
  const [microphonePermissionState, setMicrophonePermissionState] = useState("checking");
  const microphoneBlockedRef = useRef(false);
  microphoneBlockedRef.current = microphonePermissionState === "blocked";
  const [setupOpen, setSetupOpen] = useState(false);

  // The bubble runs on its own (native service); keep its login, style and language current.
  useEffect(() => {
    if (loading) return;
    bubble.configureVoiceSession(API_BASE_URL, token ?? "", persona).catch(() => {});
  }, [bubble.configureVoiceSession, loading, token, persona]);

  useEffect(() => {
    bubble.setOutputLanguage(outputLanguage || "en").catch(() => {});
  }, [bubble.setOutputLanguage, outputLanguage]);

  // File every recording the bubble made into the history: now, whenever the app
  // comes back to the foreground, and every 10 s while it is open.
  useEffect(() => {
    importPendingRecordings().catch(() => {});
    const timer = setInterval(() => {
      if (AppState.currentState === "active") importPendingRecordings().catch(() => {});
    }, 10_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") importPendingRecordings().catch(() => {});
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  // Bring dictations kept on the account (older app versions kept them only there)
  // into the phone's history: on sign-in, then at most every 5 minutes on return.
  useEffect(() => {
    if (!token || token === DEV_BYPASS_TOKEN) return undefined;
    let last = 0;
    const run = () => {
      if (Date.now() - last < 5 * 60_000) return;
      last = Date.now();
      syncFromAccount(token).catch(() => {});
    };
    run();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") run();
    });
    return () => subscription.remove();
  }, [token]);

  const checkMicrophone = useCallback(async () => {
    if (Platform.OS !== "android") {
      setMicrophonePermissionState("granted");
      return true;
    }
    const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).catch(() => false);
    // check() is false both before the first ask and after a refusal. Keep "blocked"
    // (the system will not show the prompt again) until the user grants it in Settings;
    // otherwise "denied" means the in-app prompt can still be shown.
    setMicrophonePermissionState((prev) => (granted ? "granted" : prev === "blocked" ? "blocked" : "denied"));
    return granted;
  }, []);

  useEffect(() => {
    checkMicrophone();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") checkMicrophone();
    });
    return () => subscription.remove();
  }, [checkMicrophone]);

  const requestMicrophone = useCallback(async () => {
    if (Platform.OS !== "android") return;
    if (microphoneBlockedRef.current) {
      await Linking.openSettings();
      return;
    }
    setMicrophonePermissionState("requesting");
    try {
      const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
        title: "Microphone",
        message: "Mutter needs the microphone to hear what you dictate.",
        buttonPositive: "Allow",
        buttonNegative: "Not now",
      });
      if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
        setMicrophonePermissionState("blocked");
        await Linking.openSettings();
        return;
      }
      setMicrophonePermissionState(result === PermissionsAndroid.RESULTS.GRANTED ? "granted" : "denied");
    } catch {
      setMicrophonePermissionState("denied");
    }
  }, []);

  const recheckPermissions = useCallback(async () => {
    await Promise.all([
      checkMicrophone(),
      bubble.refreshPermission().catch(() => false),
      bubble.refreshTextInputPermission().catch(() => false),
    ]);
  }, [checkMicrophone, bubble.refreshPermission, bubble.refreshTextInputPermission]);

  const permissions = {
    microphone: microphonePermissionState,
    overlay: bubble.permissionState,
    typing: bubble.textInputPermissionState,
  };
  const permissionsReady =
    Platform.OS !== "android" ||
    (permissions.microphone === "granted" && permissions.overlay === "granted" && permissions.typing === "granted");

  const appContext = {
    bubble,
    permissions,
    permissionsReady,
    requestMicrophone,
    recheckPermissions,
    openSetup: () => setSetupOpen(true),
  };

  if (!isSupabaseConfigured && token !== DEV_BYPASS_TOKEN) {
    return <ConfigMissingScreen />;
  }

  if (loading) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={colors.text} />
      </View>
    );
  }

  if (!token) {
    return <WelcomeScreen startAtSignIn={welcomeSeen} onSeen={() => setWelcomeSeen(true)} />;
  }

  if (!setupDone || setupOpen) {
    return (
      <AppContext.Provider value={appContext}>
        <SetupScreen
          reopened={setupDone}
          onDone={() => {
            setSetupDone(true);
            setSetupOpen(false);
            bubble.activateBubble().catch(() => {});
          }}
        />
      </AppContext.Provider>
    );
  }

  return (
    <AppContext.Provider value={appContext}>
      <MainNavigator />
    </AppContext.Provider>
  );
}

function MainTabs() {
  const [lastTab, setLastTab] = usePersistentState(KEYS.LAST_TAB, SCREENS.HOME);
  return (
    <Tab.Navigator
      initialRouteName={[SCREENS.HOME, SCREENS.HISTORY, SCREENS.STYLE, SCREENS.SETTINGS].includes(lastTab) ? lastTab : SCREENS.HOME}
      screenOptions={{ headerShown: false, animation: "shift", sceneStyle: { backgroundColor: colors.bg } }}
      screenListeners={{ focus: (event) => setLastTab(event.target?.split("-")[0]) }}
      tabBar={(props) => <TabBar {...props} />}
    >
      <Tab.Screen name={SCREENS.HOME} component={HomeScreen} />
      <Tab.Screen name={SCREENS.HISTORY} component={HistoryScreen} />
      <Tab.Screen name={SCREENS.STYLE} component={StyleScreen} />
      <Tab.Screen name={SCREENS.SETTINGS} component={SettingsScreen} />
    </Tab.Navigator>
  );
}

function MainNavigator() {
  return (
    <NavigationContainer ref={navigationRef} theme={navTheme}>
      <RootStack.Navigator
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          animation: "slide_from_right",
        }}
      >
        <RootStack.Screen name={SCREENS.TABS} component={MainTabs} />
        <RootStack.Screen name={SCREENS.DETAIL} component={DictationScreen} />
        <RootStack.Screen name={SCREENS.ACCOUNT} component={AccountScreen} />
        <RootStack.Screen name={SCREENS.LANGUAGE} component={LanguageScreen} />
        <RootStack.Screen name={SCREENS.AGENT} component={AgentScreen} />
        <RootStack.Screen
          name={SCREENS.PERSONALIZATION}
          component={PersonalizationScreen}
          options={{ animation: "fade_from_bottom" }}
        />
      </RootStack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { alignItems: "center", justifyContent: "center" },
});
