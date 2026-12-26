// The agent is Android-only (it drives other apps through an Android accessibility service).
const none = async () => null;

export const Agent = {
  available: false,
  state: none,
  tasks: async () => [],
  schedules: async () => [],
  run: async () => false,
  addSchedule: async () => false,
  removeSchedule: async () => false,
  open: async () => false,
  isPinned: async () => false,
  setPinned: none,
  isOfferOn: async () => false,
  setOfferOn: none,
};
