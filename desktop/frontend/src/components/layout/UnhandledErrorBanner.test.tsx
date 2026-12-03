import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent, cleanup } from "@testing-library/react";

vi.mock("../../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return { CoreCallError, callCore: vi.fn(), onCoreEvent: vi.fn() };
});

import { UnhandledErrorBanner } from "./UnhandledErrorBanner";
import { CoreCallError } from "../../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

/** jsdom has no PromiseRejectionEvent; the banner only reads `.reason`. */
function reject(reason: unknown) {
  const e = new Event("unhandledrejection") as any;
  e.reason = reason;
  act(() => { window.dispatchEvent(e); });
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("UnhandledErrorBanner", () => {
  it("shows nothing until something goes wrong", () => {
    render(<UnhandledErrorBanner />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the specific reason of a core error that no screen handled", () => {
    render(<UnhandledErrorBanner />);
    reject(new Err("Core call failed.", "The database is locked.", "Close other copies of Tyleax."));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/Something didn’t work/);
    expect(alert.textContent).toMatch(/The database is locked/);
    expect(alert.textContent).toMatch(/Close other copies of Tyleax/);
  });

  it("shows any other error, and even a rejection that carries no message", () => {
    render(<UnhandledErrorBanner />);
    reject(new Error("The core process is not running."));
    reject(undefined);
    const text = screen.getAllByRole("alert").map((a) => a.textContent).join(" | ");
    expect(text).toMatch(/The core process is not running/);
    expect(screen.getAllByRole("alert").length).toBe(2);
  });

  it("counts identical repeats instead of stacking them", () => {
    render(<UnhandledErrorBanner />);
    for (let i = 0; i < 4; i++) reject(new Error("same problem"));
    expect(screen.getAllByRole("alert").length).toBe(1);
    expect(screen.getByRole("alert").textContent).toMatch(/×4/);
  });

  it("keeps at most the three most recent different problems", () => {
    render(<UnhandledErrorBanner />);
    for (const n of ["one", "two", "three", "four"]) reject(new Error(`problem ${n}`));
    const text = screen.getAllByRole("alert").map((a) => a.textContent).join(" | ");
    expect(screen.getAllByRole("alert").length).toBe(3);
    expect(text).not.toMatch(/problem one/);
    expect(text).toMatch(/problem four/);
  });

  it("can be dismissed, and goes away by itself after a while", () => {
    vi.useFakeTimers();
    render(<UnhandledErrorBanner />);
    reject(new Error("first"));
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByRole("alert")).toBeNull();
    reject(new Error("second"));
    expect(screen.getByRole("alert")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(15500); });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a deliberate cancel (AbortError)", () => {
    render(<UnhandledErrorBanner />);
    reject(new DOMException("aborted", "AbortError"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("stops listening when it is removed (no leaked listener)", () => {
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<UnhandledErrorBanner />);
    const handler = added.mock.calls.find((c) => c[0] === "unhandledrejection")![1];
    unmount();
    expect(removed).toHaveBeenCalledWith("unhandledrejection", handler);
    added.mockRestore(); removed.mockRestore();
  });
});
