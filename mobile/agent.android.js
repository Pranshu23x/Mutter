import { NativeModules } from "react-native";

// Talks to the separately installed Mutter Agent app through the bubble's native module.
// Every call resolves (null / false) instead of throwing when the agent isn't installed.
const Native = NativeModules.FloatingBubble;

async function query(what) {
  const json = await Native.agentQuery(what).catch(() => null);
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

export const Agent = {
  available: true,
  state: () => query("state"), // { serviceOn, server } or null when not installed / not same-key
  tasks: async () => (await query("tasks")) ?? [],
  schedules: async () => (await query("schedules")) ?? [],
  run: (command, source = "app") => Native.agentRun(command, source),
  addSchedule: (command, hour, minute, daily) => Native.agentAddSchedule(command, hour, minute, daily),
  removeSchedule: (id) => Native.agentRemoveSchedule(id),
  open: () => Native.openAgentApp(),
  isPinned: () => Native.isAgentPinned(),
  setPinned: (pinned) => Native.setAgentPinned(pinned),
  // The "Do it" chip beside the bubble after each dictation.
  isOfferOn: () => Native.isAgentOfferOn(),
  setOfferOn: (on) => Native.setAgentOffer(on),
};
