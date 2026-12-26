// Account: who you are, your plan and today's words, sign out, delete.
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { ArrowLeft, LogOut, Trash2 } from "lucide-react-native";
import { useAuth } from "../auth/AuthContext";
import { usePlan } from "../auth/PlanContext";
import { useUsage } from "../auth/UsageContext";
import { PURCHASES_AVAILABLE_IN_APP } from "../config/storePolicy";
import { deleteAllDictations, useStats } from "../db/dictations";
import { Button, Card, IconButton, Kicker, ListBlock, Reveal, Row, Screen, Segmented, Txt } from "../ui/components";
import { colors, fonts } from "../ui/theme";

export default function AccountScreen({ navigation }) {
  const { email, signOut, deleteAccount } = useAuth();
  const { isPro, currentPeriodEnd, planLabel, startCheckout, pollUntilActive } = usePlan();
  const usage = useUsage();
  const stats = useStats();
  const [cycle, setCycle] = useState("monthly");
  const [upgrading, setUpgrading] = useState(false);
  const [payError, setPayError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const upgrade = async () => {
    setUpgrading(true);
    setPayError("");
    try {
      await startCheckout(cycle);
      const activated = await pollUntilActive();
      if (!activated) setPayError("Payment received. Activation is still pending; check again in a moment.");
    } catch (error) {
      setPayError(error.message || "Server not reachable");
    } finally {
      setUpgrading(false);
    }
  };

  const confirmSignOut = () =>
    Alert.alert("Sign out?", "Your history stays on this phone.", [
      { text: "Cancel", style: "cancel" },
      { text: "Sign out", style: "destructive", onPress: () => signOut() },
    ]);

  const confirmDelete = () =>
    Alert.alert(
      "Delete account?",
      "This permanently deletes your account, subscription data and everything saved on our servers, and clears the history on this phone. It can't be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete account",
          style: "destructive",
          onPress: async () => {
            setDeleting(true);
            try {
              await deleteAccount();
              await deleteAllDictations({ forgetHidden: true });
            } catch (error) {
              Alert.alert("Couldn't delete your account", error.message || "Please try again.");
            } finally {
              setDeleting(false);
            }
          },
        },
      ]
    );

  return (
    <Screen>
      <View style={styles.topBar}>
        <IconButton icon={ArrowLeft} onPress={() => navigation.goBack()} accessibilityLabel="Back" />
      </View>

      <Reveal index={0} style={styles.hero}>
        <View style={styles.avatar}>
          <Txt style={styles.avatarText}>{(email || "M").charAt(0).toUpperCase()}</Txt>
        </View>
        <Txt variant="heading" style={{ marginTop: 14 }} numberOfLines={1}>
          {email || "Signed in"}
        </Txt>
        <Txt variant="mono" style={{ marginTop: 6 }}>
          {planLabel.toUpperCase()} PLAN · {stats.words.toLocaleString()} WORDS SPOKEN
        </Txt>
      </Reveal>

      {usage.loaded && usage.limit > 0 ? (
        <Reveal index={1}>
          <Card>
            <View style={styles.usageHead}>
              <Txt variant="label">Words today</Txt>
              <Txt style={[styles.usageLeft, usage.atLimit && { color: colors.danger }]}>
                {usage.atLimit ? "0" : usage.remaining.toLocaleString()} left
              </Txt>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.round(usage.pct * 100)}%` }, usage.atLimit && { backgroundColor: colors.danger }]} />
            </View>
            <Txt variant="mono" style={{ marginTop: 10 }}>
              {usage.usage.toLocaleString()} / {usage.limit.toLocaleString()} · RESETS AT MIDNIGHT UTC{usage.isMock ? " · DEMO" : ""}
            </Txt>
          </Card>
        </Reveal>
      ) : null}

      {isPro ? (
        <Reveal index={2} style={{ marginTop: 12 }}>
          <Card>
            <Txt variant="kicker" style={{ color: colors.accent }}>
              Mutter Pro
            </Txt>
            <Txt variant="small" style={{ marginTop: 8 }}>
              {currentPeriodEnd ? `Renews on ${new Date(currentPeriodEnd).toLocaleDateString()}` : "Active"}
            </Txt>
          </Card>
        </Reveal>
      ) : PURCHASES_AVAILABLE_IN_APP ? (
        <Reveal index={2} style={{ marginTop: 12 }}>
          <Card>
            <Txt variant="heading">Mutter Pro</Txt>
            <Txt variant="small" style={{ marginTop: 4, marginBottom: 14 }}>
              Higher daily limits for people who talk a lot.
            </Txt>
            <Segmented
              value={cycle}
              onChange={setCycle}
              options={[
                { value: "monthly", label: "₹299 / month" },
                { value: "yearly", label: "₹2,999 / year" },
              ]}
            />
            <Button label="Upgrade" variant="primary" size="lg" full loading={upgrading} onPress={upgrade} style={{ marginTop: 14 }} />
            {payError ? (
              <Txt variant="small" style={{ color: colors.danger, marginTop: 10 }}>
                {payError}
              </Txt>
            ) : null}
          </Card>
        </Reveal>
      ) : null}

      <Reveal index={3} style={{ marginTop: 26 }}>
        <Kicker>Account</Kicker>
        <ListBlock>
          <Row icon={LogOut} title="Sign out" subtitle="History stays on this phone" onPress={confirmSignOut} />
          <Row
            icon={Trash2}
            title={deleting ? "Deleting…" : "Delete account"}
            destructive
            disabled={deleting}
            onPress={confirmDelete}
          />
        </ListBlock>
      </Reveal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  topBar: { paddingTop: 8, paddingBottom: 4, flexDirection: "row" },
  hero: { alignItems: "center", paddingVertical: 20 },
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: { fontFamily: fonts.semibold, fontSize: 28, color: colors.onAccent, letterSpacing: -0.5 },
  usageHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  usageLeft: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.surface4, overflow: "hidden" },
  fill: { height: 4, backgroundColor: colors.accent },
});
