import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
const handlers: Record<string, Function[]> = {};
let responder: (method: string, params: any) => any;

vi.mock("../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }),
    onCoreEvent: vi.fn(async (name: string, cb: Function) => {
      (handlers[name] ??= []).push(cb);
      return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
    }),
  };
});

import { Templates } from "./Templates";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const tpl = (id: string, name: string, fonts = 2, mode = "side_by_side") => ({ id, name, templateType: "comparison", data: { mode, fonts: Array.from({ length: fonts }, (_, i) => ({ i })) }, createdAt: "" });
let templates: ReturnType<typeof tpl>[];

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "template.list": return { templates };
      case "template.delete": templates = templates.filter((t) => t.id !== p.id); return {};
      case "template.applyComparison": return { comparisonId: "c9", skippedFonts: [] };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  templates = [tpl("t1", "Poster headline", 3, "side_by_side"), tpl("t2", "Overlay test", 1, "overlay")];
  responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("Templates - list and apply", () => {
  it("lists templates with their mode and font count", async () => {
    render(<Templates />);
    await screen.findByText("Poster headline");
    expect(screen.getByText("side by side · 3 fonts")).toBeTruthy();
    expect(screen.getByText("overlay · 1 font")).toBeTruthy();
  });

  it("asks for the new comparison's name inside the page - not with window.prompt, which a desktop webview may not support", async () => {
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);   // what such a webview does: answers "cancelled"
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    const name = screen.getByLabelText("Name for the new comparison") as HTMLInputElement;
    expect(name.value).toBe("Poster headline (copy)");
    await change(name, "April poster");
    await click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(named("template.applyComparison")[0].params).toEqual({ templateId: "t1", name: "April poster" }));
    await screen.findByText(/Created - open Comparison Studio/);
    expect(prompt).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Name for the new comparison")).toBeNull();     // the form closes
  });

  it("Enter submits the name; Escape / Cancel does nothing", async () => {
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    await click(screen.getByRole("button", { name: "Cancel" }));
    expect(named("template.applyComparison").length).toBe(0);
    await click(screen.getAllByText("Apply")[0]);
    await act(async () => { fireEvent.submit(screen.getByLabelText("Name for the new comparison").closest("form")!); });
    await waitFor(() => expect(named("template.applyComparison").length).toBe(1));
  });

  it("will not create a comparison with an empty name", async () => {
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    await change(screen.getByLabelText("Name for the new comparison"), "   ");
    expect((screen.getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says how many fonts were skipped because they are no longer in the library", async () => {
    responder = backend((m) => (m === "template.applyComparison" ? { comparisonId: "c9", skippedFonts: ["a", "b"] } : undefined));
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    await click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/2 font\(s\) from the original are no longer in your library/);
  });

  it("a failed apply is shown with the reason, and the form stays so you can try again", async () => {
    responder = backend((m) => { if (m === "template.applyComparison") throw new Err("Core call failed.", "A comparison with that name exists."); });
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    await click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/A comparison with that name exists/);
    expect(screen.getByLabelText("Name for the new comparison")).toBeTruthy();
    expect(screen.queryByText(/Created - open/)).toBeNull();
  });

  it("an old 'Created' message does not linger once you do something else", async () => {
    render(<Templates />);
    await click((await screen.findAllByText("Apply"))[0]);
    await click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/Created - open/);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await click(screen.getAllByLabelText("Delete template")[1]);
    await waitFor(() => expect(screen.queryByText(/Created - open/)).toBeNull());
  });
});

describe("Templates - delete, load problems, staying up to date", () => {
  it("asks before deleting; 'no' does nothing, 'yes' deletes", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Templates />);
    await click((await screen.findAllByLabelText("Delete template"))[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("template.delete").length).toBe(0);
    confirm.mockReturnValue(true);
    await click(screen.getAllByLabelText("Delete template")[0]);
    await waitFor(() => expect(screen.queryByText("Poster headline")).toBeNull());
    expect(named("template.delete")[0].params).toEqual({ id: "t1" });
  });

  it("a failed delete is shown and the template stays", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    responder = backend((m) => { if (m === "template.delete") throw new Err("Core call failed.", "Template is in use."); });
    render(<Templates />);
    await click((await screen.findAllByLabelText("Delete template"))[0]);
    await screen.findByText(/Template is in use/);
    expect(screen.getByText("Poster headline")).toBeTruthy();
  });

  it("a template list that cannot be loaded is shown", async () => {
    responder = backend((m) => { if (m === "template.list") throw new Error("The core process is not running."); });
    render(<Templates />);
    await screen.findByText(/The core process is not running/);
  });

  it("with no templates it says how to make one; if the core was still starting, it asks once more a second later", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    templates = [];
    render(<Templates />);
    await screen.findByText(/Save as template/);
    templates = [tpl("t1", "Arrived late")];
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    await screen.findByText("Arrived late");
  });

  it("reloads when the core announces it has started", async () => {
    templates = [];
    render(<Templates />);
    await screen.findByText(/Save as template/);
    templates = [tpl("t1", "After restart")];
    await act(async () => { (handlers["application.started"] ?? []).forEach((f) => f({})); });
    await screen.findByText("After restart");
  });

  it("picks up a template saved on ANOTHER screen as soon as you come back to this one", async () => {
    const { rerender } = render(<Templates active />);
    await screen.findByText("Poster headline");
    rerender(<Templates active={false} />);                          // you went to Comparison Studio…
    templates = [...templates, tpl("t3", "Saved elsewhere")];        // …and saved a template there
    expect(screen.queryByText("Saved elsewhere")).toBeNull();
    rerender(<Templates active />);                                  // back on Templates
    await screen.findByText("Saved elsewhere");
  });
});
