import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const calls: { method: string; params: any }[] = [];
const handlers: Record<string, Function[]> = {};
let responder: (method: string, params: any) => any;
vi.mock("./client", () => ({
  callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }),
  onCoreEvent: vi.fn(async (name: string, cb: Function) => {
    (handlers[name] ??= []).push(cb);
    return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
  }),
}));

import { SettingsStore, SETTINGS_DEBOUNCE_MS } from "./settingsStore";

// Vitest runs in Node; the front-end tsconfig has no Node typings, so describe just what is used.
type Listener = (...args: unknown[]) => void;
const nodeProcess = (globalThis as unknown as { process: { on(event: string, f: Listener): void; off(event: string, f: Listener): void } }).process;

const writes = (key?: string) => calls.filter((c) => c.method === "settings.set" && (key === undefined || c.params.key === key));
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const setVisibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
};

let stores: Array<() => void> = [];
/** A store that has already loaded `saved` from the (fake) core. */
async function started(saved: Record<string, string> = {}) {
  responder = (m) => (m === "settings.getAll" ? saved : {});
  const store = new SettingsStore();
  stores.push(store.start());
  await tick(0);
  expect(store.getSnapshot().fromCore).toBe(true);
  return store;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  stores = [];
  responder = () => ({});
});
afterEach(() => {
  for (const stop of stores) stop();
  vi.useRealTimers();
  setVisibility("visible");
});

describe("SettingsStore.setDebounced", () => {
  it("shows the value at once, but writes only the LAST one, once the changes stop", async () => {
    const store = await started();
    for (const text of ["h", "he", "hel", "hell", "hello"]) {
      store.setDebounced("ui.text", text);
      await tick(100);                                                              // a new keystroke before the delay is up each time
    }
    expect(store.getSnapshot().settings["ui.text"]).toBe("hello");                  // the screen followed every keystroke
    expect(writes()).toHaveLength(0);                                               // nothing written while typing goes on
    await tick(SETTINGS_DEBOUNCE_MS);
    expect(writes().map((w) => w.params)).toEqual([{ key: "ui.text", value: "hello" }]);
  });

  it("waits the full delay (does not write early)", async () => {
    const store = await started();
    store.setDebounced("k", "v", 1000);
    await tick(999);
    expect(writes()).toHaveLength(0);
    await tick(1);
    expect(writes()).toHaveLength(1);
  });

  it("debounces each key on its own - typing in one does not hold back another", async () => {
    const store = await started();
    store.setDebounced("a", "1");
    store.setDebounced("b", "2");
    store.setDebounced("a", "3");
    await tick(SETTINGS_DEBOUNCE_MS);
    expect(writes().map((w) => w.params).sort((x, y) => x.key.localeCompare(y.key))).toEqual([{ key: "a", value: "3" }, { key: "b", value: "2" }]);
  });

  it("an explicit `set` replaces a value still waiting - the stale one is never written afterwards", async () => {
    const store = await started();
    store.setDebounced("k", "typed");
    await store.set("k", "chosen");
    await tick(SETTINGS_DEBOUNCE_MS * 3);
    expect(writes("k").map((w) => w.params.value)).toEqual(["chosen"]);
    expect(store.getSnapshot().settings["k"]).toBe("chosen");
  });

  it("a write that was refused does not wedge the key: the next change is saved", async () => {
    const store = await started();
    responder = (m) => { if (m === "settings.set") throw new Error("disk is read-only"); return {}; };
    const refused = vi.fn();
    nodeProcess.on("unhandledRejection", refused);                                       // (the app's banner listens for the browser event of the same name)
    store.setDebounced("k", "one");
    await tick(SETTINGS_DEBOUNCE_MS);
    await vi.waitFor(() => expect(refused).toHaveBeenCalledTimes(1), { timeout: 1000 }); // it DID surface (that is how the banner hears of it)
    nodeProcess.off("unhandledRejection", refused);
    responder = () => ({});
    store.setDebounced("k", "two");
    await tick(SETTINGS_DEBOUNCE_MS);
    expect(writes("k").map((w) => w.params.value)).toEqual(["one", "two"]);
  });
});

describe("SettingsStore.flush - nothing typed is lost", () => {
  it("writes waiting values immediately, and they are not written a second time later", async () => {
    const store = await started();
    store.setDebounced("k", "v");
    await store.flush();
    expect(writes("k")).toHaveLength(1);
    await tick(SETTINGS_DEBOUNCE_MS * 3);
    expect(writes("k")).toHaveLength(1);
  });

  it("a flushed value's old timer cannot come back later and overwrite a newer choice", async () => {
    const store = await started();
    store.setDebounced("k", "a");
    await store.flush();                                                            // "a" is saved…
    await store.set("k", "b");                                                      // …then you choose "b"
    await tick(SETTINGS_DEBOUNCE_MS * 3);                                           // the timer that was set for "a" would fire in here
    expect(writes("k").map((w) => w.params.value)).toEqual(["a", "b"]);
    expect(store.getSnapshot().settings["k"]).toBe("b");
  });

  it("is a harmless no-op with nothing waiting", async () => {
    const store = await started();
    await store.flush();
    expect(writes()).toHaveLength(0);
  });

  it("tries every waiting value even if one is refused, then reports the refusal", async () => {
    const store = await started();
    responder = (m, p) => { if (m === "settings.set" && p.key === "bad") throw new Error("nope"); return {}; };
    store.setDebounced("bad", "1");
    store.setDebounced("good", "2");
    await expect(store.flush()).rejects.toThrow("nope");
    expect(writes("good")).toHaveLength(1);
  });

  it("happens when the store is stopped (the screen is going away)", async () => {
    responder = (m) => (m === "settings.getAll" ? {} : {});
    const store = new SettingsStore();
    const stop = store.start();
    await tick(0);
    store.setDebounced("k", "v");
    stop();
    await tick(0);
    expect(writes("k")).toHaveLength(1);
  });

  it("happens when the window is hidden - but not when it merely becomes visible", async () => {
    const store = await started();
    store.setDebounced("k", "v");
    setVisibility("visible");
    await tick(0);
    expect(writes("k")).toHaveLength(0);
    setVisibility("hidden");
    await tick(0);
    expect(writes("k")).toHaveLength(1);
  });

  it("happens when the page is going away", async () => {
    const store = await started();
    store.setDebounced("k", "v");
    window.dispatchEvent(new Event("pagehide"));
    await tick(0);
    expect(writes("k")).toHaveLength(1);
  });
});

describe("SettingsStore - a value the core already has is not written again", () => {
  it("skips a value equal to what was loaded, writes a different one", async () => {
    const store = await started({ "theme.mode": "dark" });
    await store.set("theme.mode", "dark");
    expect(writes()).toHaveLength(0);
    await store.set("theme.mode", "light");
    expect(writes().map((w) => w.params)).toEqual([{ key: "theme.mode", value: "light" }]);
  });

  it("skips a repeat of what it has just saved", async () => {
    const store = await started();
    await store.set("k", "v");
    await store.set("k", "v");
    expect(writes()).toHaveLength(1);
  });

  it("a change back to the old value IS written when another write is still on its way (it would otherwise be lost)", async () => {
    const store = await started({ k: "x" });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = (m, p) => (m === "settings.set" && p.value === "y" ? gate.then(() => ({})) : {});
    const first = store.set("k", "y");                                               // "y" is on its way…
    const second = store.set("k", "x");                                              // …and the person changes back to what the core held
    release();
    await Promise.all([first, second]);
    expect(writes("k").map((w) => w.params.value)).toEqual(["y", "x"]);              // the last word is "x"
  });

  it("a refused save is not remembered as saved - the same value is tried again", async () => {
    const store = await started();
    responder = (m) => { if (m === "settings.set") throw new Error("busy"); return {}; };
    await expect(store.set("k", "v")).rejects.toThrow("busy");
    responder = () => ({});
    await store.set("k", "v");
    expect(writes("k")).toHaveLength(2);
  });

  it("a late load does not overwrite what is known about a key changed meanwhile", async () => {
    // The core holds "light". You pick "dark" before the settings have arrived; that save goes out after the load
    // request, so the load's answer still says "light". Choosing "light" again afterwards must really be saved.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = (m) => (m === "settings.getAll" ? gate.then(() => ({ theme: "light" })) : {});
    const store = new SettingsStore();
    stores.push(store.start());
    await store.set("theme", "dark");
    release();
    await tick(0);
    expect(store.getSnapshot().settings["theme"]).toBe("dark");
    await store.set("theme", "light");
    expect(writes("theme").map((w) => w.params.value)).toEqual(["dark", "light"]);
  });
});

describe("SettingsStore - loading", () => {
  it("asks the core once even if started twice in a row (StrictMode starts, stops and starts again)", async () => {
    responder = (m) => (m === "settings.getAll" ? { a: "1" } : {});
    const store = new SettingsStore();
    const stop1 = store.start();
    stop1();
    stores.push(store.start());
    await tick(0);
    expect(calls.filter((c) => c.method === "settings.getAll")).toHaveLength(1);
    expect(store.getSnapshot().settings).toEqual({ a: "1" });
  });

  it("an answer that arrives after a stop is still kept", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = (m) => (m === "settings.getAll" ? gate.then(() => ({ a: "1" })) : {});
    const store = new SettingsStore();
    const stop = store.start();
    stop();
    release();
    await tick(0);
    expect(store.getSnapshot().fromCore).toBe(true);
  });

  it("notifies subscribers on a change, and stops after they unsubscribe", async () => {
    const store = await started();
    const heard = vi.fn();
    const off = store.subscribe(heard);
    await store.set("k", "1");
    expect(heard).toHaveBeenCalledTimes(1);
    off();
    await store.set("k", "2");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("does not notify when a change leaves the value as it was", async () => {
    const store = await started({ k: "1" });
    const heard = vi.fn();
    store.subscribe(heard);
    store.setDebounced("k", "1");
    expect(heard).not.toHaveBeenCalled();
  });
});
