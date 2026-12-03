import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
const handlers: Record<string, Function[]> = {};
let responder: (method: string, params: any) => any;

vi.mock("../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string) { super(message); this.reason = reason; }
  }
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => {
      calls.push({ method, params });
      return responder(method, params);
    }),
    onCoreEvent: vi.fn(async (name: string, cb: Function) => {
      (handlers[name] ??= []).push(cb);
      return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
    }),
  };
});
vi.mock("../core/useFontFace", () => ({ useFontFace: () => ({ fontFamily: null, loading: false }) }));
vi.mock("../core/useSettings", () => ({
  useSettings: () => ({ settings: {}, set: vi.fn(), setDebounced: vi.fn() }),
  getSetting: (_s: any, _k: string, d: string) => d,
}));
const startJob = vi.fn(async () => undefined);
vi.mock("../core/useJobs", () => ({ useJobs: () => ({ startJob }) }));
vi.mock("../core/SelectionContext", () => ({ useSelection: () => ({ selected: null, select: vi.fn() }) }));
vi.mock("../core/BasketContext", () => ({ useBaskets: () => ({ updateFontActivation: vi.fn() }) }));
const chartProps: any[] = [];
vi.mock("../components/fonts/ChartSearch", () => ({ ChartSearch: (p: any) => { chartProps.push(p); return null; } }));

import { FontManager } from "./FontManager";
import { CoreCallError } from "../core/client";

// The real class is mocked above; this is just its (message, reason?, suggestion?) shape.
const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const LIBS = [{ id: "lib-a", name: "Alpha", rootPath: "/a" }, { id: "lib-b", name: "Beta", rootPath: "/b" }];
const font = (i: number) => ({ fontId: `f${i}`, fileName: `Font${i}.ttf`, format: "ttf", styleName: "Regular", weight: 400, width: 5,
  isItalic: false, isVariable: false, designer: null, foundry: null, license: null, glyphCount: 10, fileSize: 1, unicodeCoverage: {},
  activatedAt: null, activationCount: 0, isFavorite: false, matchedBecause: [] });

function baseResponder(extra?: (m: string, p: any) => any) {
  return (method: string, params: any) => {
    const r = extra?.(method, params);
    if (r !== undefined) return r;
    switch (method) {
      case "library.list": return { libraries: LIBS };
      case "classification.listTags": return { tags: [] };
      case "search.run": return { results: [font(1), font(2), font(3)], total: 3 };
      case "search.distributions": return { axes: {} };
      default: return {};
    }
  };
}
const searches = () => calls.filter((c) => c.method === "search.run");
const settle = async (ms = 400) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

beforeEach(() => {
  cleanup(); calls.length = 0; chartProps.length = 0; startJob.mockClear();
  for (const k of Object.keys(handlers)) delete handlers[k];
  (globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
  responder = baseResponder();
});

describe("FontManager", () => {
  it("searches once on mount, across ALL libraries", async () => {
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await settle();
    console.log("SEARCH_CALLS_ON_MOUNT:", searches().length, JSON.stringify(searches().map((s) => s.params.query.libraryId ?? "ALL")));
    expect(searches().length).toBe(1);
    expect(searches()[0].params.query.libraryId).toBeUndefined();
  });

  it("offers a library picker and filters by the chosen library", async () => {
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByTitle(/Chart search/)); });
    const select = (await screen.findByTitle("Show fonts from")) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.text)).toEqual(["All libraries", "Alpha", "Beta"]);
    await act(async () => { fireEvent.change(select, { target: { value: "lib-b" } }); });
    await waitFor(() => expect(searches().some((s) => s.params.query.libraryId === "lib-b")).toBe(true));
    expect(chartProps[chartProps.length - 1].libraryId).toBe("lib-b");
    await act(async () => { fireEvent.change(select, { target: { value: "" } }); });
    await waitFor(() => expect(searches()[searches().length - 1].params.query.libraryId).toBeUndefined());
    expect(chartProps[chartProps.length - 1].libraryId).toBeUndefined();
  });

  it("does not search on every keystroke", async () => {
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await settle(); calls.length = 0;
    const input = screen.getByPlaceholderText("Search fonts…");
    for (const text of ["r", "ro", "rob", "robo", "robot", "roboto"]) {
      await act(async () => { fireEvent.change(input, { target: { value: text } }); });
    }
    await settle(700);
    console.log("SEARCHES_FOR_6_KEYSTROKES:", searches().length);
    expect(searches().length).toBe(1);
    expect(searches()[0].params.query.text).toBe("roboto");
  });

  it("shows an error with a retry (not 'No fonts found') when the search fails", async () => {
    let fail = true;
    responder = baseResponder((m) => { if (m === "search.run" && fail) throw new Err("Search failed.", "database is locked"); return undefined; });
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Couldn't load fonts")).toBeTruthy());
    expect(screen.queryByText("No fonts found")).toBeNull();
    fail = false;
    await act(async () => { fireEvent.click(screen.getByText("Try again")); });
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
  });

  it("a FAILED scan ends 'Scanning…' (it used to stay stuck until restart)", async () => {
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByTitle("Import fonts")); });
    await act(async () => { fireEvent.click(await screen.findByText("Rescan Alpha")); });
    expect(screen.getByText("Scanning…")).toBeTruthy();
    await act(async () => { (handlers["job.failed"] ?? []).forEach((cb) => cb({ jobType: "library.scan", message: "folder not found" })); });
    await waitFor(() => expect(screen.queryByText("Scanning…")).toBeNull());
    expect(screen.getByText(/The scan failed: folder not found/)).toBeTruthy();
  });

  it("a cancelled scan also ends 'Scanning…'", async () => {
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByTitle("Import fonts")); });
    await act(async () => { fireEvent.click(await screen.findByText("Rescan Beta")); });
    await act(async () => { (handlers["job.cancelled"] ?? []).forEach((cb) => cb({ jobType: "library.scan" })); });
    await waitFor(() => expect(screen.queryByText("Scanning…")).toBeNull());
  });

  it("tells you when activating a font fails", async () => {
    responder = baseResponder((m) => { if (m === "font.activate") throw new Err("Activation failed.", "Windows rejected Font1.ttf"); return undefined; });
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getAllByText("Activate")[0]); });
    await waitFor(() => expect(screen.getByText("Windows rejected Font1.ttf")).toBeTruthy());
  });

  it("creating a library whose scan can't start keeps it created (no error dialog, no stuck spinner)", async () => {
    startJob.mockRejectedValueOnce(new Error("job queue unavailable"));
    responder = baseResponder((m) => { if (m === "library.create") return { library: { id: "lib-c", name: "Gamma", rootPath: "/c" } }; return undefined; });
    render(<FontManager />);
    await waitFor(() => expect(screen.getByText("Font1.ttf")).toBeTruthy());
    await act(async () => { fireEvent.click(screen.getByTitle("Import fonts")); });
    await act(async () => { fireEvent.click(await screen.findByText("+ Add a new font folder…")); });
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText("e.g. Design Fonts"), { target: { value: "Gamma" } });
      fireEvent.change(screen.getByPlaceholderText("C:\\path\\to\\fonts"), { target: { value: "/c" } });
    });
    await act(async () => { fireEvent.click(screen.getByText("Create & scan")); });
    await waitFor(() => expect(screen.getByText(/"Gamma" was added, but the scan couldn't start/)).toBeTruthy());
    expect(screen.queryByText("Add a font folder")).toBeNull();
    expect(screen.queryByText("Scanning…")).toBeNull();
    expect(calls.filter((c) => c.method === "library.create").length).toBe(1);
  });
});
