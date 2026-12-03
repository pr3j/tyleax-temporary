import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode, type ReactNode } from "react";
import { renderHook, render, screen, waitFor, act } from "@testing-library/react";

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

import { SettingsProvider, useSettings, getSetting } from "./useSettings";
import { SETTINGS_DEBOUNCE_MS } from "./settingsStore";

const wrapper = ({ children }: { children: ReactNode }) => <SettingsProvider>{children}</SettingsProvider>;
const mountHook = () => renderHook(() => useSettings(), { wrapper });

const getAllCalls = () => calls.filter((c) => c.method === "settings.getAll").length;

beforeEach(() => {
  calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  responder = (m) => (m === "settings.getAll" ? { "theme.mode": "light", "window.size": "1280x720" } : {});
});
afterEach(() => { vi.useRealTimers(); });

describe("useSettings", () => {
  it("loads everything saved, and says when it has", async () => {
    const { result } = mountHook();
    expect(result.current.loaded).toBe(false);
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings).toEqual({ "theme.mode": "light", "window.size": "1280x720" });
  });

  it("a change shows at once and is saved; a refusal is passed on to the caller (not swallowed)", async () => {
    const { result } = mountHook();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { await result.current.set("theme.accent", "teal"); });
    expect(result.current.settings["theme.accent"]).toBe("teal");
    expect(calls.find((c) => c.method === "settings.set")!.params).toEqual({ key: "theme.accent", value: "teal" });

    responder = (m) => { if (m === "settings.set") throw new Error("disk is read-only"); return {}; };
    let outcome: unknown;
    await act(async () => { outcome = await result.current.set("theme.mode", "dark").catch((e: Error) => e); });
    expect((outcome as Error).message).toBe("disk is read-only");
    expect(result.current.settings["theme.mode"]).toBe("dark");                      // still applies for this session
  });

  it("if the core was not ready at launch, it asks again by itself - saved settings are not lost for the whole session", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    responder = (m) => { if (m === "settings.getAll") { if (!up) throw new Error("core not started"); return { "theme.mode": "light" }; } return {}; };
    const { result } = mountHook();
    await waitFor(() => expect(getAllCalls()).toBe(1));
    expect(result.current.loaded).toBe(false);                                       // not "loaded with defaults": still waiting
    up = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(getSetting(result.current.settings, "theme.mode", "dark")).toBe("light");
  });

  it("also loads as soon as the core announces it has started", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let up = false;
    responder = (m) => { if (m === "settings.getAll") { if (!up) throw new Error("core not started"); return { "theme.accent": "rose" }; } return {}; };
    const { result } = mountHook();
    await waitFor(() => expect(getAllCalls()).toBe(1));
    up = true;
    await act(async () => { (handlers["application.started"] ?? []).forEach((f) => f({})); });
    await waitFor(() => expect(result.current.settings["theme.accent"]).toBe("rose"));
    expect(result.current.loaded).toBe(true);
  });

  it("gives up after a few tries and carries on with the defaults, instead of waiting for ever", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    responder = (m) => { if (m === "settings.getAll") throw new Error("core never came up"); return {}; };
    const { result } = mountHook();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(result.current.loaded).toBe(true);
    expect(getAllCalls()).toBeLessThanOrEqual(6);
    expect(getSetting(result.current.settings, "theme.mode", "dark")).toBe("dark");
  });

  it("`fromCore` is true only when the settings were really read - never merely because it gave up", async () => {
    const ok = mountHook();
    expect(ok.result.current.fromCore).toBe(false);
    await waitFor(() => expect(ok.result.current.fromCore).toBe(true));
    ok.unmount();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    responder = (m) => { if (m === "settings.getAll") throw new Error("core never came up"); return {}; };
    const down = mountHook();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(down.result.current.loaded).toBe(true);                                   // settled…
    expect(down.result.current.fromCore).toBe(false);                                // …but nothing was actually read
  });

  it("a change made before a late load arrives is not overwritten by it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = (m) => (m === "settings.getAll" ? gate.then(() => ({ "theme.mode": "light", "theme.accent": "blue" })) : {});
    const { result } = mountHook();
    await act(async () => { await result.current.set("theme.mode", "dark"); });     // you chose dark while the saved settings were still loading
    await act(async () => { release(); await Promise.resolve(); });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings["theme.mode"]).toBe("dark");                      // your choice wins…
    expect(result.current.settings["theme.accent"]).toBe("blue");                    // …the rest still arrives
  });

  it("stops retrying and listening when removed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    responder = (m) => { if (m === "settings.getAll") throw new Error("down"); return {}; };
    const { unmount } = mountHook();
    await waitFor(() => expect(getAllCalls()).toBe(1));
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(getAllCalls()).toBe(1);
    expect(Object.values(handlers).flat().length).toBe(0);
  });
});

describe("one shared settings store", () => {
  function Reader({ label }: { label: string }) {
    const { settings } = useSettings();
    return <p data-testid={label}>{getSetting(settings, "theme.accent", "none")}</p>;
  }
  function Writer() {
    const { set } = useSettings();
    return <button onClick={() => void set("theme.accent", "teal")}>pick</button>;
  }

  it("loads once for the whole app, and a change made on one screen shows on every other at once", async () => {
    render(<SettingsProvider><Reader label="a" /><Reader label="b" /><Writer /></SettingsProvider>);
    await waitFor(() => expect(getAllCalls()).toBe(1));
    await act(async () => { screen.getByText("pick").click(); });
    expect(screen.getByTestId("a").textContent).toBe("teal");
    expect(screen.getByTestId("b").textContent).toBe("teal");
    expect(getAllCalls()).toBe(1);                                                   // (it used to be one load per screen that used settings)
  });

  it("keeps the same settings when the provider itself re-renders (a parent updating must not reset them)", async () => {
    function Probe() { const { settings } = useSettings(); return <p data-testid="mode">{getSetting(settings, "theme.mode", "none")}</p>; }
    const { rerender } = render(<SettingsProvider><Probe /></SettingsProvider>);
    await waitFor(() => expect(screen.getByTestId("mode").textContent).toBe("light"));
    rerender(<SettingsProvider><Probe /></SettingsProvider>);
    expect(screen.getByTestId("mode").textContent).toBe("light");                    // still there, not back to the default while it "loads" again
    expect(getAllCalls()).toBe(1);
  });

  it("the save functions keep one identity while settings change (effects that depend on them must not re-run)", async () => {
    const { result } = mountHook();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const { set, setDebounced, flush } = result.current;
    await act(async () => { await result.current.set("theme.accent", "teal"); });
    expect(result.current.settings["theme.accent"]).toBe("teal");
    expect(result.current.set).toBe(set);
    expect(result.current.setDebounced).toBe(setDebounced);
    expect(result.current.flush).toBe(flush);
  });

  it("refuses to be used outside the provider, with a message that says what to do", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useSettings())).toThrow("useSettings must be used within a SettingsProvider");
    quiet.mockRestore();
  });

  it("works under React StrictMode (which starts and stops effects twice in development) and still loads once", async () => {
    const { result } = renderHook(() => useSettings(), { wrapper: ({ children }) => <StrictMode><SettingsProvider>{children}</SettingsProvider></StrictMode> });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.settings["theme.mode"]).toBe("light");
    expect(getAllCalls()).toBe(1);
  });

  it("a value typed on one screen is written once, after you stop - and is not lost when the app is closed first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result, unmount } = mountHook();
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => { for (const t of ["a", "ab", "abc"]) result.current.setDebounced("ui.text", t); });
    expect(result.current.settings["ui.text"]).toBe("abc");
    expect(calls.filter((c) => c.method === "settings.set")).toHaveLength(0);
    unmount();                                                                       // the window goes away before the delay is up
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(calls.filter((c) => c.method === "settings.set").map((c) => c.params)).toEqual([{ key: "ui.text", value: "abc" }]);
    await act(async () => { await vi.advanceTimersByTimeAsync(SETTINGS_DEBOUNCE_MS * 3); });
    expect(calls.filter((c) => c.method === "settings.set")).toHaveLength(1);
  });
});
