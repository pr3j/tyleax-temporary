import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
let responder: (method: string, params: any) => any;

vi.mock("../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }),
    onCoreEvent: vi.fn(async () => () => undefined),
  };
});

import { PerformanceProfiler } from "./PerformanceProfiler";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const metric = (id: string, over: any = {}) => ({ id, category: "scan", label: "Scan: Fonts", durationMs: 2500, memoryMb: null, meta: { fonts: 120 }, createdAt: "2026-01-01T10:00:00Z", ...over });
let summary: any; let history: any[];

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "performance.getSummary": return summary;
      case "performance.getHistory": return { history };
      case "performance.captureSnapshot": history = [metric("m9", { category: "memory", label: p.label, durationMs: null, memoryMb: 210, meta: null }), ...history]; return {};
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
  cleanup(); calls.length = 0;
  summary = { avgScanMs: 2500, avgSearchMs: 80, currentMemoryMb: 187.42 };
  history = [metric("m1"), metric("m2", { category: "search", label: "Search: serif", durationMs: 42, meta: null })];
  responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("PerformanceProfiler", () => {
  it("shows the averages (in ms or s), current memory, and recent activity", async () => {
    render(<PerformanceProfiler />);
    await screen.findByText("Scan: Fonts");
    expect(screen.getAllByText("2.50 s").length).toBeGreaterThan(0);
    expect(screen.getByText("80 ms")).toBeTruthy();
    expect(screen.getByText("187.4 MB")).toBeTruthy();
    expect(screen.getByText("fonts: 120")).toBeTruthy();
    expect(named("performance.getHistory")[0].params).toEqual({ limit: 50 });
  });

  it("shows a dash for a figure that has no data yet", async () => {
    summary = { avgScanMs: null, avgSearchMs: null, currentMemoryMb: null };
    history = [];
    render(<PerformanceProfiler />);
    await screen.findByText("No metrics yet");
    expect(screen.getAllByText("-").length).toBe(3);
  });

  it("a failed load says so, with a way to try again (it used to be a blank page)", async () => {
    let fail = true;
    responder = backend((m) => { if (m === "performance.getSummary" && fail) throw new Err("Core call failed.", "The metrics table is unreadable."); });
    render(<PerformanceProfiler />);
    await screen.findByText(/The metrics table is unreadable/);
    fail = false;
    await click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Scan: Fonts");
  });

  it("shows the numbers from scans and searches you ran while you were on another screen (it used to be frozen at app start)", async () => {
    const { rerender } = render(<PerformanceProfiler active />);
    await screen.findByText("Scan: Fonts");
    rerender(<PerformanceProfiler active={false} />);
    history = [metric("m7", { label: "Scan: Brand new library" }), ...history];
    summary = { ...summary, avgScanMs: 9000 };
    rerender(<PerformanceProfiler active />);
    await screen.findByText("Scan: Brand new library");
    expect(screen.getAllByText("9.00 s").length).toBeGreaterThan(0);
  });

  it("captures a memory snapshot and shows it", async () => {
    render(<PerformanceProfiler />);
    await screen.findByText("Scan: Fonts");
    await click(screen.getByRole("button", { name: /Capture Snapshot/ }));
    await waitFor(() => expect(named("performance.captureSnapshot")[0].params).toEqual({ label: "Manual snapshot" }));
    await screen.findByText("Manual snapshot");
  });

  it("a failed snapshot is shown with the reason - core error or not - and the button comes back", async () => {
    render(<PerformanceProfiler />);
    await screen.findByText("Scan: Fonts");
    responder = backend((m) => { if (m === "performance.captureSnapshot") throw new Err("Core call failed.", "Memory sampling is unavailable."); });
    await click(screen.getByRole("button", { name: /Capture Snapshot/ }));
    await screen.findByText(/Memory sampling is unavailable/);
    expect((screen.getByRole("button", { name: /Capture Snapshot/ }) as HTMLButtonElement).disabled).toBe(false);
    responder = backend((m) => { if (m === "performance.captureSnapshot") throw new Error("the core is busy"); });
    await click(screen.getByRole("button", { name: /Capture Snapshot/ }));
    await screen.findByText(/the core is busy/);
  });
});
