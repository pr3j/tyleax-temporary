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

import { KnowledgeBase } from "./KnowledgeBase";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const profile = (fontId: string, fileName: string, over: any = {}) => ({
  fontId, fileName, firstImported: "2026-01-02T00:00:00Z", lastIndexed: null,
  dna: { computedMeasurements: { capHeight: 700, isSerif: false }, manualTraits: {} },
  tags: [{ id: "t1", name: "Geometric", category: null, importance: 1 }], journalEntries: [],
  relationships: { manual: [], computedSimilar: [] },
  usedIn: { comparisons: [{ id: "c1", name: "Poster test" }], collections: [], brandSystems: [], moodboards: [] }, ...over,
});
let fonts: { id: string; fileName: string }[];
let totalFonts: number;

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "font.list": {
        const matching = p.query ? fonts.filter((f) => f.fileName.toLowerCase().includes(String(p.query).toLowerCase())) : fonts;
        return { fonts: matching.slice(0, p.limit ?? matching.length), total: p.query ? matching.length : totalFonts };
      }
      case "knowledge.getFontProfile": return profile(p.fontId, fonts.find((f) => f.id === p.fontId)?.fileName ?? p.fontId);
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  fonts = [{ id: "f1", fileName: "Roboto.ttf" }, { id: "f2", fileName: "Lato.ttf" }, { id: "f3", fileName: "Garamond.ttf" }];
  totalFonts = 3; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("KnowledgeBase - the list", () => {
  it("opens on the first font and shows what Tyleax knows about it", async () => {
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    expect(screen.getByText("Cap height")).toBeTruthy();
    expect(screen.getByText("Geometric")).toBeTruthy();
    expect(screen.getByText("Poster test")).toBeTruthy();
    expect(named("knowledge.getFontProfile")[0].params).toEqual({ fontId: "f1" });
  });

  it("does NOT ask for the whole library: it takes a first page and says when the list is cut off", async () => {
    totalFonts = 1500;
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    expect(named("font.list")[0].params.limit).toBe(200);
    expect(screen.getByText(/Showing the first 3 of 1,500 - search to narrow it down/)).toBeTruthy();
  });

  it("says nothing about a cut-off when everything is shown", async () => {
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it("searches the whole library (debounced) so a font beyond the first page can still be found", async () => {
    totalFonts = 1500;
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await change(screen.getByPlaceholderText("Search fonts…"), "gara");
    expect(named("font.list").some((c) => c.params.query === "gara")).toBe(false);          // not on every keystroke
    await waitFor(() => expect(named("font.list").at(-1)!.params).toEqual({ query: "gara", limit: 200 }));
    await click(await screen.findByRole("button", { name: "Garamond.ttf" }));
    await screen.findByRole("heading", { name: "Garamond.ttf" });
  });

  it("says when a search matches nothing, and keeps the search box so it can be cleared", async () => {
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await change(screen.getByPlaceholderText("Search fonts…"), "zzzz");
    await screen.findByText(/No fonts match “zzzz”/);
    await change(screen.getByPlaceholderText("Search fonts…"), "");
    await screen.findByRole("button", { name: "Lato.ttf" });
  });

  it("only the latest search is shown, however late an older one answers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "font.list" && p.query === "ro" ? gate.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }], total: 1 })) : inner(m, p));
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await change(screen.getByPlaceholderText("Search fonts…"), "ro");
    await sleep(350);
    await change(screen.getByPlaceholderText("Search fonts…"), "lat");
    await waitFor(() => expect(named("font.list").some((c) => c.params.query === "lat")).toBe(true));   // the newer search has really been sent
    await waitFor(() => expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Lato.ttf"]));
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();
    expect(screen.getByRole("button", { name: "Lato.ttf" })).toBeTruthy();
  });
});

describe("KnowledgeBase - switching fonts and failing", () => {
  it("switching quickly: a slow profile for the OLD font never shows under the new one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "knowledge.getFontProfile" && p.fontId === "f2" ? gate.then(() => inner(m, p)) : inner(m, p));
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await click(screen.getByRole("button", { name: "Lato.ttf" }));          // stuck at the gate
    await click(screen.getByRole("button", { name: "Garamond.ttf" }));
    await screen.findByRole("heading", { name: "Garamond.ttf" });
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.getByRole("heading", { name: "Garamond.ttf" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Lato.ttf" })).toBeNull();
  });

  it("while a new font's profile is loading, the previous font's profile is not shown under its name", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "knowledge.getFontProfile" && p.fontId === "f2" ? gate.then(() => inner(m, p)) : inner(m, p));
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await click(screen.getByRole("button", { name: "Lato.ttf" }));
    expect(screen.queryByRole("heading", { name: "Roboto.ttf" })).toBeNull();      // f2 has not answered yet
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByRole("heading", { name: "Lato.ttf" });
  });

  it("a profile that fails to load shows why, and the previous font's profile is not left on screen", async () => {
    responder = backend((m, p) => { if (m === "knowledge.getFontProfile" && p.fontId === "f2") throw new Err("Core call failed.", "That font file is missing."); });
    render(<KnowledgeBase />);
    await screen.findByRole("heading", { name: "Roboto.ttf" });
    await click(screen.getByRole("button", { name: "Lato.ttf" }));
    await screen.findByText(/That font file is missing/);
    expect(screen.queryByRole("heading", { name: "Roboto.ttf" })).toBeNull();
  });

  it("a font list that cannot be loaded is shown", async () => {
    responder = backend((m) => { if (m === "font.list") throw new Error("The core process is not running."); });
    render(<KnowledgeBase />);
    await screen.findByText(/The core process is not running/);
  });
});

describe("KnowledgeBase - staying up to date", () => {
  it("an app opened before anything was scanned shows the fonts once you come back to this screen (it used to say 'scan a library first' until a restart)", async () => {
    fonts = []; totalFonts = 0;
    const { rerender } = render(<KnowledgeBase active />);
    await screen.findByText(/Scan a library first/);
    rerender(<KnowledgeBase active={false} />);            // you went to the Font Manager and scanned…
    fonts = [{ id: "f1", fileName: "Roboto.ttf" }]; totalFonts = 1;
    rerender(<KnowledgeBase active />);                    // …and came back
    await screen.findByRole("heading", { name: "Roboto.ttf" });
  });

  it("also picks the fonts up when the core announces it has started", async () => {
    fonts = []; totalFonts = 0;
    render(<KnowledgeBase />);
    await screen.findByText(/Scan a library first/);
    fonts = [{ id: "f1", fileName: "Roboto.ttf" }]; totalFonts = 1;
    await act(async () => { (handlers["application.started"] ?? []).forEach((f) => f({})); });
    await screen.findByRole("heading", { name: "Roboto.ttf" });
  });
});
