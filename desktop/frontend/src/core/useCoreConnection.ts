import { useCallback, useEffect, useRef, useState } from "react";
import { callCore, onCoreEvent, CoreCallError } from "./client";
import { describeError } from "./describeError";

export interface CoreInfo {
  coreVersion: string;
  pythonVersion: string;
  platform: string;
  uptimeSeconds: number;
  memoryMb: number | null;
  dbPath: string;
  schemaVersion: string;
  tableCounts: Record<string, number>;
}

export type ConnectionState = "connecting" | "connected" | "error";

/** While the core has never answered, ask again after these delays (it is usually just still starting) before calling it an error. */
const STARTUP_RETRY_DELAYS_MS = [400, 800, 1500, 3000, 5000];

interface CoreConnection {
  state: ConnectionState;
  info: CoreInfo | null;
  errorMessage: string | null;
  errorSuggestion: string | null;
  refresh: () => Promise<void>;
}

/**
 * Single source of truth for "is the core engine alive right now" - the
 * status bar and the Dashboard both read from this rather than each
 * polling system.getInfo independently.
 */
export function useCoreConnection(): CoreConnection {
  const [state, setState] = useState<ConnectionState>("connecting");
  const [info, setInfo] = useState<CoreInfo | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorSuggestion, setErrorSuggestion] = useState<string | null>(null);

  const everConnected = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  const attempt = useCallback(async (tryNumber: number) => {
    try {
      const nextInfo = await callCore<CoreInfo>("system.getInfo");
      if (!alive.current) return;
      everConnected.current = true;
      setInfo(nextInfo);
      setState("connected");
      setErrorMessage(null);
      setErrorSuggestion(null);
    } catch (err) {
      if (!alive.current) return;
      // Never connected yet: the core is most likely still starting. Stay "connecting" and ask again soon - showing an
      // error at every launch (and waiting up to 15 s for the next check) would be wrong.
      const delay = STARTUP_RETRY_DELAYS_MS[tryNumber];
      if (!everConnected.current && delay !== undefined) {
        retryTimer.current = setTimeout(() => void attempt(tryNumber + 1), delay);
        return;
      }
      setState("error");
      setErrorMessage(describeError(err));
      setErrorSuggestion(err instanceof CoreCallError ? err.suggestion : null);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    await attempt(0);
  }, [attempt]);

  useEffect(() => {
    alive.current = true;
    refresh();
    const unlistenReady = onCoreEvent("core.ready", () => refresh());
    const unlistenDisconnected = onCoreEvent("core:disconnected", () => {
      setState("error");
      setErrorMessage("The core engine process stopped unexpectedly.");
      setErrorSuggestion("Restart Tyleax. If this keeps happening, check data/logs/core.log.");
    });
    const unlistenFatal = onCoreEvent<{ message?: string; suggestion?: string }>(
      "core:fatal",
      (data) => {
        setState("error");
        setErrorMessage(data?.message ?? "The core engine failed to start.");
        setErrorSuggestion(data?.suggestion ?? "Restart Tyleax.");
      },
    );

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 15_000);

    return () => {
      alive.current = false;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      unlistenReady.then((f) => f());
      unlistenDisconnected.then((f) => f());
      unlistenFatal.then((f) => f());
      window.clearInterval(interval);
    };
  }, [refresh]);

  return { state, info, errorMessage, errorSuggestion, refresh };
}
