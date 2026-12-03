import { callCore, onCoreEvent } from "./client";

/** If the first load fails (the core is still starting), try again after these delays, then carry on with defaults. */
const RETRY_DELAYS_MS = [500, 1500, 4000, 8000];

/** How long a `setDebounced` value waits for a newer one before it is written. */
export const SETTINGS_DEBOUNCE_MS = 350;

export interface SettingsSnapshot {
  /** Saved values plus any change made this session. */
  readonly settings: Readonly<Record<string, string>>;
  /** "Settled": the saved settings arrived - or, after a few failed tries, we gave up and carry on with the defaults. */
  readonly loaded: boolean;
  /** Stricter: true ONLY once the settings really were read from the core. Anything that stores its own data in
   * settings (the baskets) must hydrate and save on THIS, never on `loaded` - otherwise "the load failed, so there is
   * nothing saved" would be written back over the saved data. */
  readonly fromCore: boolean;
}

interface PendingWrite {
  value: string;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * The one place the app's settings live (settings.get/set/getAll over a plain SQLite key/value table).
 *
 * - **One load, shared.** Every screen reads the same snapshot, so a change made anywhere is seen everywhere at once.
 * - **Optimistic.** A change shows immediately; saving happens behind it.
 * - **`set`** saves now and returns the save promise (rejects if the core refuses - the value still applies for this
 *   session, and a caller that ignores the promise gets the app-wide "something didn't work" banner).
 * - **`setDebounced`** is for values that change many times in a row (typing, dragging a slider or colour picker): the
 *   screen updates at once, but only the last value is written, once the changes stop. Pending writes are flushed when
 *   the window is hidden and when the store is stopped, so nothing typed is lost.
 * - A value the core already holds is not written again (loading baskets used to rewrite them on every launch).
 *
 * Framework-free on purpose: React reads it through `useSyncExternalStore` (see `useSettings.tsx`).
 */
export class SettingsStore {
  private snapshot: SettingsSnapshot = { settings: {}, loaded: false, fromCore: false };
  private readonly listeners = new Set<() => void>();

  /** Changes made this session. A late load must not overwrite them. */
  private readonly changed = new Map<string, string>();
  /** What the core is known to hold for each key (from the load and from saves that succeeded). */
  private readonly saved = new Map<string, string>();
  private readonly pending = new Map<string, PendingWrite>();
  /** Writes sent to the core and not yet answered, per key. */
  private readonly inFlight = new Map<string, number>();

  private running = false;
  private succeeded = false;
  private loading = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  // Arrow properties: they are handed straight to `useSyncExternalStore`, which calls them detached.
  readonly getSnapshot = (): SettingsSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Starts loading (with retries) and listening for the core and the window. Returns the matching stop function.
   * Safe to start again after a stop (React StrictMode does exactly that in development). */
  start(): () => void {
    this.running = true;

    const unlisten = onCoreEvent("application.started", () => {
      // The core says when it is ready: no need to wait for the next scheduled try.
      this.clearRetry();
      void this.load(0);
    });
    // A refused write is left to surface as an unhandled rejection (the app-wide banner), like every other save.
    const onHide = () => {
      if (document.visibilityState === "hidden") void this.flush();
    };
    const onPageHide = () => void this.flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);

    void this.load(0);

    return () => {
      this.running = false;
      this.clearRetry();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void unlisten.then((f) => f());
      void this.flush();
    };
  }

  /** Applies the change now and saves it now. Resolves when saved; rejects if the core refuses. */
  set(key: string, value: string): Promise<unknown> {
    this.cancelPending(key); // an explicit save supersedes a value still waiting its turn
    this.apply(key, value);
    return this.save(key, value);
  }

  /** Applies the change now; writes it once `delayMs` pass without a newer value for the same key. A refused write
   * surfaces as an unhandled rejection (the app-wide banner), exactly like a `set` whose promise is ignored. */
  setDebounced(key: string, value: string, delayMs: number = SETTINGS_DEBOUNCE_MS): void {
    this.apply(key, value);
    this.cancelPending(key);
    const timer = setTimeout(() => {
      this.pending.delete(key);
      void this.save(key, value);
    }, delayMs);
    this.pending.set(key, { value, timer });
  }

  /** Writes every waiting `setDebounced` value now. Rejects (after trying all of them) if any write was refused. */
  async flush(): Promise<void> {
    const waiting = [...this.pending.entries()];
    for (const [, { timer }] of waiting) clearTimeout(timer);
    this.pending.clear();
    const results = await Promise.allSettled(waiting.map(([key, { value }]) => this.save(key, value)));
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (refused) throw refused.reason;
  }

  // ── internals ───────────────────────────────────────────────────────────────────────────────────────────────────

  private apply(key: string, value: string): void {
    this.changed.set(key, value);
    if (this.snapshot.settings[key] === value) return;
    this.publish({ ...this.snapshot, settings: { ...this.snapshot.settings, [key]: value } });
  }

  private async save(key: string, value: string): Promise<unknown> {
    // Skip only when the core certainly ends up with this value: it holds it now AND no other write for the key is
    // still on its way (a pending "y" would otherwise win over a skipped revert to "x").
    if ((this.inFlight.get(key) ?? 0) === 0 && this.saved.get(key) === value) return undefined;
    this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + 1);
    try {
      const result = await callCore("settings.set", { key, value });
      this.saved.set(key, value);
      return result;
    } finally {
      const left = (this.inFlight.get(key) ?? 1) - 1;
      if (left === 0) this.inFlight.delete(key);
      else this.inFlight.set(key, left);
    }
  }

  private cancelPending(key: string): void {
    const waiting = this.pending.get(key);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(key);
  }

  private clearRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private async load(tryNumber: number): Promise<void> {
    if (this.succeeded || this.loading) return;
    this.loading = true;
    try {
      const all = await callCore<Record<string, string>>("settings.getAll");
      // Data that arrived is valid even if the store was stopped meanwhile, so it is always kept.
      this.succeeded = true;
      // A key changed this session has its own save bookkeeping; an answer that predates that save must not
      // overwrite it (a later "change it back" would then be skipped as "already saved").
      for (const [key, value] of Object.entries(all)) if (!this.changed.has(key)) this.saved.set(key, value);
      this.publish({
        settings: { ...all, ...Object.fromEntries(this.changed) },
        loaded: true,
        fromCore: true,
      });
    } catch {
      if (!this.running || this.succeeded) return;
      const delay = RETRY_DELAYS_MS[tryNumber];
      if (delay === undefined) {
        this.publish({ ...this.snapshot, loaded: true }); // gave up: carry on with the defaults rather than waiting for ever
      } else {
        this.retryTimer = setTimeout(() => void this.load(tryNumber + 1), delay);
      }
    } finally {
      this.loading = false;
    }
  }

  private publish(next: SettingsSnapshot): void {
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }
}
