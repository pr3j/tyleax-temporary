import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

const handlers: Record<string, Function[]> = {};
let infoCalls = 0;
let responder: () => any;
vi.mock("./client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return {
    CoreCallError,
    callCore: vi.fn(async () => { infoCalls++; return responder(); }),
    onCoreEvent: vi.fn(async (name: string, cb: Function) => {
      (handlers[name] ??= []).push(cb);
      return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
    }),
  };
});

import { useCoreConnection } from "./useCoreConnection";
import { CoreCallError } from "./client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;
const INFO = { coreVersion: "1.0", pythonVersion: "3.12", platform: "win", uptimeSeconds: 1, memoryMb: 100, dbPath: "x", schemaVersion: "16", tableCounts: {} };
const emit = (name: string, data?: any) => act(async () => { (handlers[name] ?? []).forEach((f) => f(data)); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  infoCalls = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  responder = () => INFO;
});
afterEach(() => { vi.useRealTimers(); });

describe("useCoreConnection", () => {
  it("connects and shows the core's details", async () => {
    const { result } = renderHook(() => useCoreConnection());
    expect(result.current.state).toBe("connecting");
    await waitFor(() => expect(result.current.state).toBe("connected"));
    expect(result.current.info?.coreVersion).toBe("1.0");
    expect(result.current.errorMessage).toBeNull();
  });

  it("a core that is still starting at launch is 'connecting', not 'error' - it keeps asking, quickly, until it answers", async () => {
    let up = false;
    responder = () => { if (!up) throw new Error("core not started yet"); return INFO; };
    const states: string[] = [];
    const { result } = renderHook(() => { const c = useCoreConnection(); states.push(c.state); return c; });
    await waitFor(() => expect(infoCalls).toBe(1));
    expect(result.current.state).toBe("connecting");
    await advance(500);
    expect(result.current.state).toBe("connecting");
    up = true;
    await advance(1000);
    await waitFor(() => expect(result.current.state).toBe("connected"));
    expect(states).not.toContain("error");                                             // never flashed an error
    expect(infoCalls).toBeLessThanOrEqual(4);                                           // and it did not wait for the 15 s poll
  });

  it("if the core never answers it eventually says so - with the real reason, not a blank", async () => {
    responder = () => { throw new Error("core process not running"); };
    const { result } = renderHook(() => useCoreConnection());
    await advance(20000);
    expect(result.current.state).toBe("error");
    expect(result.current.errorMessage).toMatch(/core process not running/);
  });

  it("a refusal from the core shows its message and its suggestion", async () => {
    responder = () => { throw new Err("The core reported a problem.", "Database is locked.", "Close other copies of Tyleax."); };
    const { result } = renderHook(() => useCoreConnection());
    await advance(20000);
    expect(result.current.state).toBe("error");
    expect(result.current.errorMessage).toMatch(/Database is locked|The core reported a problem/);
    expect(result.current.errorSuggestion).toBe("Close other copies of Tyleax.");
  });

  it("once it has connected, a failure is shown at once (no 'connecting' retries), with the real reason, and it recovers", async () => {
    const { result } = renderHook(() => useCoreConnection());
    await waitFor(() => expect(result.current.state).toBe("connected"));
    responder = () => { throw new Error("pipe closed"); };
    await advance(15500);                                                              // the periodic check
    await waitFor(() => expect(result.current.state).toBe("error"));
    expect(result.current.errorMessage).toMatch(/pipe closed/);
    responder = () => INFO;
    await advance(15500);
    await waitFor(() => expect(result.current.state).toBe("connected"));
    expect(result.current.errorMessage).toBeNull();
  });

  it("an error message from an earlier failure is not left showing beside a different failure", async () => {
    const { result } = renderHook(() => useCoreConnection());
    await waitFor(() => expect(result.current.state).toBe("connected"));
    await emit("core:disconnected");
    expect(result.current.errorMessage).toMatch(/stopped unexpectedly/);
    responder = () => { throw new Error("now it is something else"); };
    await advance(15500);
    await waitFor(() => expect(result.current.errorMessage).toMatch(/now it is something else/));
  });

  it("'disconnected' and 'fatal' events show an error immediately; 'ready' reconnects", async () => {
    const { result } = renderHook(() => useCoreConnection());
    await waitFor(() => expect(result.current.state).toBe("connected"));
    await emit("core:fatal", { message: "Python not found.", suggestion: "Reinstall Tyleax." });
    expect(result.current.state).toBe("error");
    expect(result.current.errorMessage).toBe("Python not found.");
    expect(result.current.errorSuggestion).toBe("Reinstall Tyleax.");
    await emit("core:disconnected");
    expect(result.current.errorMessage).toMatch(/stopped unexpectedly/);
    await emit("core.ready");
    await waitFor(() => expect(result.current.state).toBe("connected"));
  });

  it("checks again every 15 s while the window is visible, and not while it is hidden", async () => {
    renderHook(() => useCoreConnection());
    await waitFor(() => expect(infoCalls).toBe(1));
    await advance(15100);
    expect(infoCalls).toBe(2);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await advance(30000);
    expect(infoCalls).toBe(2);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("stops everything when removed", async () => {
    responder = () => { throw new Error("down"); };
    const { unmount } = renderHook(() => useCoreConnection());
    await waitFor(() => expect(infoCalls).toBe(1));
    unmount();
    const before = infoCalls;
    await advance(60000);
    expect(infoCalls).toBe(before);
    expect(Object.values(handlers).flat().length).toBe(0);
  });
});
