import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

const calls: string[] = [];
const handlers: Record<string, Function[]> = {};
let failList = false;
vi.mock("./client", () => ({
  callCore: vi.fn(async (method: string) => { calls.push(method); if (method === "jobs.list") { if (failList) throw new Error("core down"); return { jobs: [{ id: "j1", status: "running" }] }; } return {}; }),
  onCoreEvent: vi.fn(async (name: string, cb: Function) => {
    (handlers[name] ??= []).push(cb);
    return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
  }),
}));

import { useJobs } from "./useJobs";

const listCalls = () => calls.filter((c) => c === "jobs.list").length;
const emit = (name: string) => (handlers[name] ?? []).forEach((f) => f({}));
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => { calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k]; failList = false; });

describe("useJobs", () => {
  it("loads the job list on mount", async () => {
    const { result } = renderHook(() => useJobs());
    await waitFor(() => expect(result.current.jobs.length).toBe(1));
  });

  it("a flood of progress events (one per font while measuring) costs a handful of requests, not one each", async () => {
    renderHook(() => useJobs());
    await waitFor(() => expect(listCalls()).toBe(1));
    await act(async () => { for (let i = 0; i < 300; i++) emit("job.progress"); });
    await sleep(600);
    expect(listCalls()).toBeLessThanOrEqual(4);
  });

  it("still catches up: the list is refreshed after the flood", async () => {
    renderHook(() => useJobs());
    await waitFor(() => expect(listCalls()).toBe(1));
    await act(async () => { for (let i = 0; i < 50; i++) emit("job.progress"); });
    await waitFor(() => expect(listCalls()).toBeGreaterThanOrEqual(2), { timeout: 1500 });
  });

  it("job lifecycle events (started, completed, failed, cancelled) refresh at once", async () => {
    renderHook(() => useJobs());
    await waitFor(() => expect(listCalls()).toBe(1));
    for (const [i, ev] of ["job.queued", "job.started", "job.completed", "job.failed", "job.cancelled"].entries()) {
      await act(async () => { emit(ev); });
      await waitFor(() => expect(listCalls()).toBe(2 + i), { timeout: 300 });
    }
  });

  it("keeps showing the last known jobs when a refresh fails", async () => {
    const { result } = renderHook(() => useJobs());
    await waitFor(() => expect(result.current.jobs.length).toBe(1));
    failList = true;
    await act(async () => { emit("job.completed"); });
    await sleep(50);
    expect(result.current.jobs.length).toBe(1);
  });

  it("stops listening when removed", async () => {
    const { unmount } = renderHook(() => useJobs());
    await waitFor(() => expect(listCalls()).toBe(1));
    unmount();
    await sleep(10);
    expect(Object.values(handlers).flat().length).toBe(0);
  });
});
