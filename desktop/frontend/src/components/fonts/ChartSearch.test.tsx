import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";
import { useState } from "react";

const calls: { method: string; params: any }[] = [];
const handlers: Record<string, Function[]> = {};
let responder: (method: string, params: any) => any;

vi.mock("../../core/client", () => {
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
const startJob = vi.fn(async (..._a: any[]) => undefined);
vi.mock("../../core/useJobs", () => ({ useJobs: () => ({ startJob }) }));

import { ChartSearch, type SearchState } from "./ChartSearch";
import { CoreCallError } from "../../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

// Two buckets spanning 0-100 on the "weight" axis: a drag across 20 %-60 % of the chart is the range 20-60.
const axis = (over: any = {}) => ({
  label: "Weight", total: 10, measured: 10,
  buckets: [{ min: 0, max: 50, count: 4 }, { min: 50, max: 100, count: 6 }],
  categories: [{ name: "light", label: "Light", min: 0, max: 50 }, { name: "heavy", label: "Heavy", min: 50, max: null }],
  ...over,
});
let axes: Record<string, any>;
let saved: { id: string; name: string; query: any }[];

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "search.distributions": return { axes };
      case "search.listSaved": return { savedSearches: saved };
      case "search.save": saved = [...saved, { id: `s${saved.length + 1}`, name: p.name, query: p.query }]; return {};
      case "search.deleteSaved": saved = saved.filter((s) => s.id !== p.id); return {};
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const emit = async (name: string, payload: any) => { await act(async () => { (handlers[name] ?? []).forEach((f) => f(payload)); }); };

(HTMLElement.prototype as any).setPointerCapture = vi.fn();

const spies = { applyQuery: vi.fn(), onSearch: vi.fn(), changes: [] as any[] };
let latest: SearchState;

/** A parent that owns the search state, like the Font Manager does. */
function Harness({ libraryId = "lib-a", initial }: { libraryId?: string; initial?: Partial<SearchState> }) {
  const [state, setState] = useState<SearchState>({ ranges: {}, scripts: [], isItalic: null, isVariable: null, ...initial });
  latest = state;
  return (
    <ChartSearch
      libraryId={libraryId}
      state={state}
      onChange={(patch) => { spies.changes.push(patch); setState((p) => ({ ...p, ...patch })); }}
      buildQuery={() => ({ text: "serif", ranges: state.ranges })}
      applyQuery={spies.applyQuery}
      onSearch={spies.onSearch}
    />
  );
}
const chart = () => document.querySelector(".cursor-crosshair") as HTMLElement;

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  axes = { weight: axis() }; saved = []; startJob.mockReset(); startJob.mockImplementation(async () => undefined);
  spies.applyQuery.mockReset(); spies.onSearch.mockReset(); spies.changes = [];
  responder = backend();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
});
afterEach(() => { vi.restoreAllMocks(); });

async function open(props: React.ComponentProps<typeof Harness> = {}) {
  render(<Harness {...props} />);
  await screen.findByText("Weight");
}

describe("ChartSearch - charts and filters", () => {
  it("asks for the charts of the chosen library and draws one panel per axis", async () => {
    await open();
    expect(named("search.distributions")[0].params).toEqual({ libraryId: "lib-a" });
    expect(screen.getByText("Light")).toBeTruthy();
    expect(screen.getByText("Heavy")).toBeTruthy();
  });

  it("dragging across a chart filters that axis to the dragged range", async () => {
    await open();
    await act(async () => {
      fireEvent.pointerDown(chart(), { clientX: 20, button: 0, pointerId: 1 });
      fireEvent.pointerMove(chart(), { clientX: 60, pointerId: 1 });
    });
    expect(latest.ranges.weight).toEqual({ min: 20, max: 60 });
    await act(async () => { fireEvent.pointerUp(chart(), { clientX: 60, pointerId: 1 }); });
    await act(async () => { fireEvent.pointerMove(chart(), { clientX: 90, pointerId: 1 }); });   // after letting go, moving does nothing
    expect(latest.ranges.weight).toEqual({ min: 20, max: 60 });
  });

  it("a cancelled drag (pointer taken away) stops selecting instead of following the mouse", async () => {
    await open();
    await act(async () => {
      fireEvent.pointerDown(chart(), { clientX: 20, button: 0, pointerId: 1 });
      fireEvent.pointerMove(chart(), { clientX: 40, pointerId: 1 });
      fireEvent.pointerCancel(chart(), { pointerId: 1 });
    });
    await act(async () => { fireEvent.pointerMove(chart(), { clientX: 95, pointerId: 1 }); });
    expect(latest.ranges.weight).toEqual({ min: 20, max: 40 });
  });

  it("a category chip selects its range, and clicking it again clears it", async () => {
    await open();
    await click(screen.getByText("Light"));
    expect(latest.ranges.weight).toEqual({ min: 0, max: 50 });
    await click(screen.getByText("Heavy"));
    expect(latest.ranges.weight).toEqual({ min: 50 });                // open-ended category: no max
    await click(screen.getByText("Heavy"));
    expect(latest.ranges.weight).toBeUndefined();
  });

  it("style, axes and script filters report to the parent", async () => {
    await open();
    await click(screen.getByText("Italic"));
    await click(screen.getByText("Static"));
    await click(screen.getByText("persian"));
    await click(screen.getByText("latin"));
    await click(screen.getByText("persian"));
    expect(latest).toMatchObject({ isItalic: true, isVariable: false, scripts: ["latin"] });
  });

  it("'Reset all' shows whenever ANY filter is on - including just a script or italic - and clears them all", async () => {
    await open({ initial: { scripts: ["persian"] } });
    await click(screen.getByText("Reset all"));
    expect(latest).toEqual({ ranges: {}, scripts: [], isItalic: null, isVariable: null });
    expect(screen.queryByText("Reset all")).toBeNull();
    await click(screen.getByText("Upright"));
    expect(screen.getByText("Reset all")).toBeTruthy();
  });
});

describe("ChartSearch - measuring", () => {
  beforeEach(() => { axes = { weight: axis({ measured: 4 }) }; });

  it("offers to measure the fonts that aren't measured yet, and shows the result when the job finishes", async () => {
    await open();
    expect(screen.getByText(/6 fonts aren't measured yet/)).toBeTruthy();
    await click(screen.getByText("Measure all fonts"));
    expect(startJob).toHaveBeenCalledWith("library.computeMeasurements", { libraryId: "lib-a" });
    expect((screen.getByText("Measuring…").closest("button") as HTMLButtonElement).disabled).toBe(true);
    axes = { weight: axis() };
    await emit("job.completed", { jobType: "library.computeMeasurements", result: { analyzed: 6, failed: [], skipped: 4 } });
    await screen.findByText(/6 fonts measured, 4 already done/);
    await waitFor(() => expect(named("search.distributions").length).toBe(2));
    expect(screen.queryByText("Measuring…")).toBeNull();
  });

  it("a measuring job that fails says so and lets you try again", async () => {
    await open();
    await click(screen.getByText("Measure all fonts"));
    await emit("job.failed", { jobType: "library.computeMeasurements", message: "Disk unplugged." });
    await screen.findByText(/Disk unplugged/);
    expect((screen.getByText("Measure all fonts").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  it("if the job cannot even be started, you are told - and the button does not stay stuck on 'Measuring…'", async () => {
    startJob.mockImplementation(async () => { throw new Err("Core call failed.", "The job queue is full."); });
    await open();
    await click(screen.getByText("Measure all fonts"));
    await screen.findByText(/The job queue is full/);
    expect(screen.queryByText("Measuring…")).toBeNull();
    expect((screen.getByText("Measure all fonts").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("ChartSearch - loading problems and stale answers", () => {
  it("says so when the charts cannot be loaded", async () => {
    responder = backend((m) => { if (m === "search.distributions") throw new Err("Core call failed.", "The database is locked."); });
    render(<Harness />);
    await screen.findByText(/The database is locked/);
  });

  it("changing library: a slow answer for the OLD library never overwrites the new library's charts", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = backend((m, p) => {
      if (m !== "search.distributions") return undefined;
      return p.libraryId === "lib-a" ? gate.then(() => ({ axes: { weight: axis({ label: "OLD LIBRARY" }) } })) : { axes: { weight: axis({ label: "NEW LIBRARY" }) } };
    });
    const { rerender } = render(<Harness libraryId="lib-a" />);
    rerender(<Harness libraryId="lib-b" />);
    await screen.findByText("NEW LIBRARY");
    await act(async () => { release(); await Promise.resolve(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByText("OLD LIBRARY")).toBeNull();
    expect(screen.getByText("NEW LIBRARY")).toBeTruthy();
  });
});

describe("ChartSearch - saved searches", () => {
  it("lists saved searches; one click applies it and searches", async () => {
    saved = [{ id: "s1", name: "Heavy sans", query: { text: "sans", isItalic: false } }];
    await open();
    await click(screen.getByText("Heavy sans"));
    expect(spies.applyQuery).toHaveBeenCalledWith({ text: "sans", isItalic: false });
    expect(spies.onSearch).toHaveBeenCalledTimes(1);
  });

  it("saves the current search under a trimmed name and shows it", async () => {
    await open();
    await click(screen.getByText("Save search"));
    await change(screen.getByPlaceholderText("Name this search…"), "  My serifs  ");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Name this search…").closest("form")!); });
    await screen.findByText("My serifs");
    expect(named("search.save")[0].params).toEqual({ name: "My serifs", query: { text: "serif", ranges: {} } });
  });

  it("deletes a saved search", async () => {
    saved = [{ id: "s1", name: "Old one", query: {} }];
    await open();
    await click(screen.getByTitle("Delete saved search"));
    await waitFor(() => expect(screen.queryByText("Old one")).toBeNull());
    expect(named("search.deleteSaved")[0].params).toEqual({ id: "s1" });
  });

  it("shows failures to load, save and delete saved searches (they used to vanish silently)", async () => {
    responder = backend((m) => { if (m === "search.listSaved") throw new Err("Core call failed.", "Saved searches are unavailable."); });
    render(<Harness />);
    await screen.findByText(/Saved searches are unavailable/);
    cleanup();

    saved = [{ id: "s1", name: "Keep me", query: {} }];
    responder = backend();
    await open();
    responder = backend((m) => { if (m === "search.save") throw new Err("Core call failed.", "A search with that name exists."); });
    await click(screen.getByText("Save search"));
    await change(screen.getByPlaceholderText("Name this search…"), "Dup");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Name this search…").closest("form")!); });
    await screen.findByText(/A search with that name exists/);

    responder = backend((m) => { if (m === "search.deleteSaved") throw new Error("search store is read-only"); });
    await click(screen.getByTitle("Delete saved search"));
    await screen.findByText(/search store is read-only/);
    expect(screen.getByText("Keep me")).toBeTruthy();
  });
});
