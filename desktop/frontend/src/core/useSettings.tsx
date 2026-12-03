import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { SettingsStore } from "./settingsStore";

type SettingsApi = Pick<SettingsStore, "set" | "setDebounced" | "flush">;

interface SettingsContextValue {
  store: SettingsStore;
  api: SettingsApi;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

/**
 * Owns the app's single settings store (see `settingsStore.ts` for what it guarantees). Mount it once, above everything
 * that calls `useSettings`.
 */
export function SettingsProvider({ children }: { children: ReactNode }) {
  const ref = useRef<SettingsContextValue | null>(null);
  if (ref.current === null) {
    const store = new SettingsStore();
    ref.current = {
      store,
      // Bound once, so the functions handed to screens keep one identity for the life of the app (effects that list
      // `set` as a dependency must not re-run because the settings changed).
      api: {
        set: store.set.bind(store),
        setDebounced: store.setDebounced.bind(store),
        flush: store.flush.bind(store),
      },
    };
  }
  const { store } = ref.current;

  useEffect(() => store.start(), [store]);

  return <SettingsContext.Provider value={ref.current}>{children}</SettingsContext.Provider>;
}

/**
 * The app's settings. Every caller sees the same values: a change made on one screen shows on all of them at once.
 *
 * - `set(key, value)` saves now and returns the save promise (it rejects if the core refuses).
 * - `setDebounced(key, value)` is for values that change many times in a row (typing, a slider): the screen updates at
 *   once and only the last value is written.
 * - `loaded` means "settled" (loaded, or gave up and uses the defaults). `fromCore` is true only when the saved
 *   settings were really read - anything that stores its own data in settings must hydrate and save on `fromCore`.
 */
export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within a SettingsProvider");
  const snapshot = useSyncExternalStore(ctx.store.subscribe, ctx.store.getSnapshot);
  return useMemo(
    () => ({
      settings: snapshot.settings,
      loaded: snapshot.loaded,
      fromCore: snapshot.fromCore,
      set: ctx.api.set,
      setDebounced: ctx.api.setDebounced,
      flush: ctx.api.flush,
    }),
    [snapshot, ctx],
  );
}

export function getSetting(
  settings: Readonly<Record<string, string>>,
  key: string,
  fallback: string,
): string {
  return settings[key] ?? fallback;
}
