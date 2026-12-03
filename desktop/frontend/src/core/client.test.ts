import { describe, it, expect, vi, beforeEach } from "vitest";

const listen = vi.fn(async (_name: string, _cb: (e: { payload: unknown }) => void) => () => undefined);
vi.mock("@tauri-apps/api/event", () => ({ listen: (name: string, cb: any) => listen(name, cb) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { onCoreEvent } from "./client";

beforeEach(() => listen.mockClear());

describe("onCoreEvent", () => {
  it("listens under the name the Rust bridge emits (Tauri refuses dots: `job.progress` is delivered as `job:progress`)", async () => {
    await onCoreEvent("job.progress", () => undefined);
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen.mock.calls[0][0]).toBe("job:progress");
  });

  it("hands the handler the event's payload", async () => {
    const handler = vi.fn();
    await onCoreEvent("core.ready", handler);
    listen.mock.calls[0][1]({ payload: { ok: 1 } });
    expect(handler).toHaveBeenCalledWith({ ok: 1 });
  });
});
