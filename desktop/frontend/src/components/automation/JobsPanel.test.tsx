import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";

let jobs: any[] = [];
const actions = { pauseJob: vi.fn(), resumeJob: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn() };
vi.mock("../../core/useJobs", () => ({ useJobs: () => ({ jobs, ...actions }) }));
vi.mock("../../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return { CoreCallError, callCore: vi.fn(), onCoreEvent: vi.fn() };
});

import { JobsPanel } from "./JobsPanel";
import { CoreCallError } from "../../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;
const job = (id: string, over: any = {}) => ({ id, jobType: "library.verify", status: "queued", progress: 0, total: null, message: null, createdAt: new Date().toISOString(), updatedAt: "", priority: 0, dependsOn: [], scheduledFor: null, result: null, isPaused: false, workflowRunId: null, ...over });
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
  cleanup(); vi.useRealTimers();
  for (const a of Object.values(actions)) { a.mockReset(); a.mockResolvedValue(undefined); }
  jobs = [];
});
afterEach(() => { vi.useRealTimers(); });

describe("JobsPanel", () => {
  it("says so when there are no jobs", () => {
    render(<JobsPanel />);
    expect(screen.getByText("No jobs yet")).toBeTruthy();
  });

  it("offers the right buttons for each state", () => {
    jobs = [
      job("q", { status: "queued" }), job("p", { status: "queued", isPaused: true }), job("r", { status: "running", progress: 1, total: 4 }),
      job("f", { status: "failed", message: "Disk full" }), job("c", { status: "cancelled" }), job("d", { status: "complete" }),
    ];
    render(<JobsPanel />);
    expect(screen.getAllByRole("button", { name: /Pause/ }).length).toBe(1);
    expect(screen.getAllByRole("button", { name: /Resume/ }).length).toBe(1);
    expect(screen.getAllByRole("button", { name: /Cancel/ }).length).toBe(3);   // queued, paused-queued, running
    expect(screen.getAllByRole("button", { name: /Retry/ }).length).toBe(2);    // failed, cancelled
    expect(screen.getByText("Disk full")).toBeTruthy();
    expect(screen.getByText("paused")).toBeTruthy();
  });

  it("each button acts on its own job", async () => {
    jobs = [job("f", { status: "failed" }), job("x", { status: "complete" }), job("q")];   // the job under test is NOT first
    render(<JobsPanel />);
    await click(screen.getByRole("button", { name: /Pause/ }));
    expect(actions.pauseJob).toHaveBeenCalledWith("q");
    await click(screen.getByRole("button", { name: /Retry/ }));
    expect(actions.retryJob).toHaveBeenCalledWith("f");
    await click(screen.getAllByRole("button", { name: /Cancel/ })[0]);
    expect(actions.cancelJob).toHaveBeenCalledWith("q");
  });

  it("shows progress, and an honest estimate of the time left", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T10:00:20Z"));
    jobs = [job("r", { status: "running", progress: 50, total: 100, createdAt: "2026-01-01T10:00:00Z" })];
    const { container } = render(<JobsPanel />);
    expect(screen.getByText(/~20s remaining/)).toBeTruthy();                      // 20 s for half → 20 s left
    expect((container.querySelector(".bg-accent") as HTMLElement).style.width).toBe("50%");
  });

  it("gives no estimate when it cannot know (no total, or no progress yet)", () => {
    jobs = [job("a", { status: "running", progress: 3, total: null }), job("b", { status: "running", progress: 0, total: 10 })];
    render(<JobsPanel />);
    expect(screen.queryByText(/remaining/)).toBeNull();
  });

  it("a button the core refuses is explained, not silently ignored", async () => {
    actions.cancelJob.mockRejectedValue(new Err("Core call failed.", "The job has already finished."));
    jobs = [job("q")];
    render(<JobsPanel />);
    await click(screen.getByRole("button", { name: /Cancel/ }));
    await screen.findByText(/The job has already finished/);
    actions.retryJob.mockRejectedValue(new Error("the core is busy"));
    jobs = [job("f", { status: "failed" })];
    cleanup(); render(<JobsPanel />);
    await click(screen.getByRole("button", { name: /Retry/ }));
    await screen.findByText(/the core is busy/);
  });
});
