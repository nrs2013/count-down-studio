import { createContext, useContext } from "react";
import { useCountdownBroadcaster, type CountdownState } from "./use-countdown-broadcast";

interface AppModeContextValue {
  outputOpen: boolean;
  outputLost: boolean;
  outputFullscreen: boolean;
  openOutputWindow: () => void;
  closeOutputWindow: () => void;
  broadcast: (state: CountdownState) => void;
  requestOutputFullscreen: () => void;
  showOutputOnDisplay: (opts?: { skipPermissionCheck?: boolean }) => Promise<"opened" | "fullscreen" | "blocked" | "no-secondary" | "needs-permission">;
}

const AppModeContext = createContext<AppModeContextValue | null>(null);

export function AppModeProvider({ children }: { children: React.ReactNode }) {
  const { broadcast, openOutputWindow, closeOutputWindow, outputOpen, outputLost, outputFullscreen, requestOutputFullscreen, showOutputOnDisplay } = useCountdownBroadcaster();

  return (
    <AppModeContext.Provider value={{
      outputOpen,
      outputLost,
      outputFullscreen,
      openOutputWindow,
      closeOutputWindow,
      broadcast,
      requestOutputFullscreen,
      showOutputOnDisplay,
    }}>
      {children}
    </AppModeContext.Provider>
  );
}

export function useAppMode() {
  const ctx = useContext(AppModeContext);
  if (!ctx) throw new Error("useAppMode must be used within AppModeProvider");
  return ctx;
}
