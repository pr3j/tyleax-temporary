import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, waitFor, cleanup } from "@testing-library/react";

const handlers: Record<string, Function[]> = {};
let responder: () => any;
let calls = 0;
vi.mock("../core/client", () => ({
  callCore: vi.fn(async () => { calls++; return responder(); }),
  onCoreEvent: vi.fn(async (name: string, cb: Function) => {
    (handlers[name] ??= []).push(cb);
    return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
  }),
}));

import { ActivityFeed } from "./ActivityFeed";

const ev = (id: string, type: string, payload: any = {}) => ({ id, type, payload, createdAt: "2026-01-01T10:00:00Z" });
const emit = (name: string) => act(async () => { (handlers[name] ?? []).forEach((f) => f({})); });

beforeEach(() => { cleanup(); calls = 0; for (const k of Object.keys(handlers)) delete handlers[k]; responder = () => ({ events: [ev("1", "library.created", { name: "Fonts" }), ev("2", "project.created", { name: "Rebrand" })] }); });

describe("ActivityFeed", () => {
  it("lists what has happened, newest first as the core gives it", async () => {
    render(<ActivityFeed />);
    await screen.findByText(/Fonts/);
    expect(screen.getByText(/Rebrand/)).toBeTruthy();
  });

  it("says nothing has happened only when that is true", async () => {
    responder = () => ({ events: [] });
    render(<ActivityFeed />);
    await screen.findByText("Nothing has happened yet.");
  });

  it("a feed that could not be loaded says so - it must not claim nothing has happened", async () => {
    responder = () => { throw new Error("core not ready"); };
    render(<ActivityFeed />);
    await screen.findByText(/Couldn't load recent activity/);
    expect(screen.queryByText("Nothing has happened yet.")).toBeNull();
  });

  it("keeps the last list when a later refresh fails, and recovers when it works again", async () => {
    render(<ActivityFeed />);
    await screen.findByText(/Fonts/);
    responder = () => { throw new Error("core restarting"); };
    await emit("job.completed");
    expect(screen.getByText(/Fonts/)).toBeTruthy();                                  // still showing what it knew
    responder = () => ({ events: [ev("3", "journal.created", {})] });
    await emit("job.completed");
    await waitFor(() => expect(screen.queryByText(/Fonts/)).toBeNull());
    expect(screen.queryByText(/Couldn't load recent activity/)).toBeNull();
  });

  it("loads when the core announces it has started, if the first request came too early", async () => {
    responder = () => { throw new Error("core not ready"); };
    render(<ActivityFeed />);
    await screen.findByText(/Couldn't load recent activity/);
    responder = () => ({ events: [ev("1", "library.created", { name: "Fonts" })] });
    await emit("application.started");
    await screen.findByText(/Fonts/);
  });

  it("refreshes when things happen elsewhere, and stops listening when removed", async () => {
    const { unmount } = render(<ActivityFeed />);
    await screen.findByText(/Fonts/);
    const before = calls;
    await emit("project.created");
    await waitFor(() => expect(calls).toBeGreaterThan(before));
    unmount();
    await Promise.resolve();                                                         // listeners are released one microtask later
    expect(Object.values(handlers).flat().length).toBe(0);
  });
});
