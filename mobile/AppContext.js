import { createContext, useContext } from "react";

// Shared app state: the bubble controller, permission states and setup actions.
export const AppContext = createContext(null);

export function useApp() {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp must be used inside AppContext");
  return value;
}
