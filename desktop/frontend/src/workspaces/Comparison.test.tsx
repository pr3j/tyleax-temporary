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
vi.mock("../core/useFontFace", () => ({
  useFontFace: (id: string | null) => {
    const failed = !!id && ((globalThis as any).__failedFonts as Set<string> | undefined)?.has(id) === true;
    return { fontFamily: id && !failed ? `face-${id}` : null, loading: false, failed };
  },
}));

import { Comparison } from "./Comparison";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

interface Card { cardId: string; fontId: string; position: number; overrides: any; fileName: string; styleName: string | null }
interface Cmp { id: string; name: string; mode: string; sampleText: string; settings: any; cards: Card[] }
const FILE_NAMES: Record<string, string> = { roboto: "Roboto.ttf", lato: "Lato.ttf" };
let store: Cmp[];
let nextId: number;

const summary = (c: Cmp) => ({ id: c.id, name: c.name, mode: c.mode });
function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    const find = (id: string) => store.find((c) => c.id === id)!;
    switch (method) {
      case "project.list": return { projects: [] };
      case "comparison.list": return { comparisons: store.map(summary) };
      case "comparison.create": { const c: Cmp = { id: `c${nextId++}`, name: p.name, mode: p.mode, sampleText: "Sphinx of black quartz", settings: {}, cards: [] }; store.push(c); return { comparison: summary(c) }; }
      case "comparison.get": { const c = find(p.id); return { comparison: { ...summary(c), sampleText: c.sampleText, settings: c.settings }, fonts: c.cards }; }
      case "comparison.update": { const c = find(p.id); if (p.mode) c.mode = p.mode; if (p.sampleText !== undefined) c.sampleText = p.sampleText; if (p.settings) c.settings = p.settings; return {}; }
      case "comparison.delete": store = store.filter((c) => c.id !== p.id); return {};
      case "comparison.addFont": { const c = find(p.comparisonId); c.cards.push({ cardId: `card${nextId++}`, fontId: p.fontId, position: c.cards.length, overrides: {}, fileName: FILE_NAMES[p.fontId] ?? `${p.fontId}.ttf`, styleName: null }); return {}; }
      case "comparison.removeFont": for (const c of store) c.cards = c.cards.filter((k) => k.cardId !== p.cardId); return {};
      case "comparison.setOverrides": for (const c of store) for (const k of c.cards) if (k.cardId === p.cardId) k.overrides = p.overrides; return {};
      case "font.list": return { fonts: [{ id: "roboto", fileName: "Roboto.ttf" }, { id: "lato", fileName: "Lato.ttf" }] };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const seedCmp = (over: Partial<Cmp> = {}): Cmp => ({ id: "c1", name: "Comparison 1", mode: "side_by_side", sampleText: "Hello", settings: { fontSize: 48, color: "#e8e6e3" },
  cards: [{ cardId: "k1", fontId: "roboto", position: 0, overrides: {}, fileName: "Roboto.ttf", styleName: "Regular" }], ...over });

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  store = []; nextId = 10; responder = backend();
  vi.restoreAllMocks();
});
afterEach(() => { vi.restoreAllMocks(); });

async function openFirst() {
  render(<Comparison />);
  await click(await screen.findByText("Comparison 1"));
  await screen.findByPlaceholderText("Sample text…");
}

describe("Comparison - basics", () => {
  it("starts empty, creates a comparison, and opens it", async () => {
    render(<Comparison />);
    await screen.findByText("Comparison Studio");
    await click(screen.getByLabelText("New comparison"));
    await screen.findByPlaceholderText("Sample text…");
    expect(named("comparison.create")[0].params).toEqual({ name: "Comparison 1", mode: "side_by_side", projectId: undefined });
  });

  it("names a new comparison after the lowest unused number, not a duplicate", async () => {
    store = [seedCmp({ id: "c1", name: "Comparison 2" })];
    render(<Comparison />);
    await screen.findByText("Comparison 2");
    await click(screen.getByLabelText("New comparison"));
    await waitFor(() => expect(named("comparison.create").length).toBe(1));
    expect(named("comparison.create")[0].params.name).toBe("Comparison 1");
  });

  it("shows the fonts of the opened comparison in their own faces, and switches mode", async () => {
    store = [seedCmp()];
    await openFirst();
    expect(screen.getByText("Roboto.ttf")).toBeTruthy();
    expect(screen.getByText("Hello").style.fontFamily).toBe("face-roboto");
    await click(screen.getByText("Multi"));
    await waitFor(() => expect(named("comparison.update").some((c) => c.params.mode === "multi")).toBe(true));
  });

  it("adds a font from the search and removes it again", async () => {
    store = [seedCmp({ cards: [] })];
    await openFirst();
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await click(await screen.findByText("Lato.ttf"));
    await waitFor(() => expect(named("comparison.addFont")[0].params).toEqual({ comparisonId: "c1", fontId: "lato" }));
    await screen.findByText("Lato.ttf");
    await click(screen.getByLabelText("Remove from comparison"));
    await waitFor(() => expect(named("comparison.removeFont").length).toBe(1));
    await waitFor(() => expect(screen.queryByLabelText("Remove from comparison")).toBeNull());
  });
});

describe("Comparison - the typing and the sliders are saved once, not on every keystroke", () => {
  it("sample text: the box updates at once, the core is written once with the final text", async () => {
    store = [seedCmp()];
    await openFirst();
    const box = screen.getByPlaceholderText("Sample text…") as HTMLInputElement;
    for (const t of ["H", "Ha", "Hamburgefonts"]) await change(box, t);
    expect(box.value).toBe("Hamburgefonts");
    await sleep(900);
    const writes = named("comparison.update").filter((c) => c.params.sampleText !== undefined);
    expect(writes.length).toBe(1);
    expect(writes[0].params).toEqual({ id: "c1", sampleText: "Hamburgefonts" });
  });

  it("global size slider: the preview follows at once, one write with the final size and colour", async () => {
    store = [seedCmp()];
    await openFirst();
    const slider = screen.getAllByRole("slider")[0];
    for (const v of ["60", "72", "90"]) await change(slider, v);
    expect(screen.getByText("90px")).toBeTruthy();
    expect(screen.getByText("Hello").style.fontSize).toBe("90px");
    await sleep(900);
    const writes = named("comparison.update").filter((c) => c.params.settings);
    expect(writes.length).toBe(1);
    expect(writes[0].params).toEqual({ id: "c1", settings: { fontSize: 90, color: "#e8e6e3" } });
  });

  it("a size you just chose is not snapped back by a later refresh (adding a font)", async () => {
    store = [seedCmp({ cards: [] })];
    await openFirst();
    await change(screen.getAllByRole("slider")[0], "100");
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "r");
    await click(await screen.findByText("Roboto.ttf"));
    await screen.findByText("Roboto.ttf");
    expect(screen.getByText("100px")).toBeTruthy();
    await sleep(700);
    expect(store[0].settings).toEqual({ fontSize: 100, color: "#e8e6e3" });
  });

  it("text typed just before switching mode is saved first, never lost to the reload", async () => {
    store = [seedCmp()];
    await openFirst();
    await change(screen.getByPlaceholderText("Sample text…"), "Typed fast");
    await click(screen.getByText("Overlay"));
    await waitFor(() => expect(store[0].mode).toBe("overlay"));
    expect(store[0].sampleText).toBe("Typed fast");
    expect((screen.getByPlaceholderText("Sample text…") as HTMLInputElement).value).toBe("Typed fast");
  });

  it("pending edits are saved the moment you leave the screen, not 0.4 s later", async () => {
    store = [seedCmp()];
    await openFirst();
    await change(screen.getByPlaceholderText("Sample text…"), "Before I leave");
    expect(named("comparison.update").length).toBe(0);               // still waiting for the pause
    cleanup();                                                       // leave
    expect(named("comparison.update").at(-1)!.params).toEqual({ id: "c1", sampleText: "Before I leave" });
    await waitFor(() => expect(store[0].sampleText).toBe("Before I leave"));
  });

  it("dragging the size while a reload is in flight is not undone when the reload lands", async () => {
    store = [seedCmp({ cards: [] })];
    await openFirst();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "comparison.get" ? gate.then(() => inner(m, p)) : inner(m, p));
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "r");
    await click(await screen.findByText("Roboto.ttf"));              // adds the font, then reloads (held at the gate)
    await waitFor(() => expect(named("comparison.addFont").length).toBe(1));
    await change(screen.getAllByRole("slider")[0], "120");           // dragged while the reload is still out
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByText("Roboto.ttf");
    expect(screen.getByText("120px")).toBeTruthy();                  // the reload carried the OLD size (48)
    await sleep(700);
    expect(store[0].settings.fontSize).toBe(120);
  });

  it("pending edits go to the comparison they were typed in, even if you switch to another straight away", async () => {
    store = [seedCmp({ id: "c1", name: "Comparison 1" }), seedCmp({ id: "c2", name: "Comparison 2", sampleText: "Other" })];
    render(<Comparison />);
    await click(await screen.findByText("Comparison 1"));
    await change(await screen.findByPlaceholderText("Sample text…"), "For the first one");
    await click(screen.getByText("Comparison 2"));
    await waitFor(() => expect((screen.getByPlaceholderText("Sample text…") as HTMLInputElement).value).toBe("Other"));
    await sleep(700);
    expect(store[0].sampleText).toBe("For the first one");
    expect(store[1].sampleText).toBe("Other");
  });

  it("per-card override: the slider moves the preview at once and saves once", async () => {
    store = [seedCmp()];
    await openFirst();
    await click(screen.getByLabelText("Override this card"));
    await sleep(700);
    expect(named("comparison.setOverrides").at(-1)!.params).toEqual({ cardId: "k1", overrides: { fontSize: 48, color: "#e8e6e3" } });
    const before = named("comparison.setOverrides").length;
    const cardSlider = screen.getAllByRole("slider")[1];
    for (const v of ["20", "30", "40"]) await change(cardSlider, v);
    expect(screen.getByText("Hello").style.fontSize).toBe("40px");
    await sleep(900);
    expect(named("comparison.setOverrides").length - before).toBe(1);
    expect(named("comparison.setOverrides").at(-1)!.params).toEqual({ cardId: "k1", overrides: { fontSize: 40, color: "#e8e6e3" } });
  });
});

describe("Comparison - a font that cannot be loaded", () => {
  it("the card says so instead of drawing the sample in a fallback font", async () => {
    (globalThis as any).__failedFonts = new Set(["roboto"]);
    try {
      store = [seedCmp()];
      await openFirst();
      await screen.findByText(/This font could not be loaded, so it cannot be previewed here/);
      expect(screen.queryByText("Hello")).toBeNull();
    } finally {
      (globalThis as any).__failedFonts = new Set();
    }
  });
});

describe("Comparison - staying up to date", () => {
  it("picks up a comparison made on ANOTHER screen (from a template) as soon as you come back", async () => {
    store = [seedCmp({ id: "c1", name: "Comparison 1" })];
    const { rerender } = render(<Comparison active />);
    await screen.findByText("Comparison 1");
    rerender(<Comparison active={false} />);                         // you went to Templates…
    store.push(seedCmp({ id: "c2", name: "From a template" }));      // …and applied one
    expect(screen.queryByText("From a template")).toBeNull();
    rerender(<Comparison active />);                                 // back in Comparison Studio
    await screen.findByText("From a template");
  });
});

describe("Comparison - deleting and switching", () => {
  it("deleting the OPEN comparison clears the screen (it used to keep showing the deleted one)", async () => {
    store = [seedCmp()];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openFirst();
    await click(screen.getByTitle("Delete comparison"));
    await screen.findByText("Comparison Studio");
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
    expect(store.length).toBe(0);
  });

  it("asks before deleting, and does nothing if you say no", async () => {
    store = [seedCmp()];
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await openFirst();
    await click(screen.getByTitle("Delete comparison"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("comparison.delete").length).toBe(0);
    expect(screen.getByText("Roboto.ttf")).toBeTruthy();
  });

  it("a comparison that fails to open shows why, and never leaves the previous one on screen under the new name", async () => {
    store = [seedCmp({ id: "c1", name: "Comparison 1" }), seedCmp({ id: "c2", name: "Comparison 2", cards: [{ cardId: "k9", fontId: "lato", position: 0, overrides: {}, fileName: "Lato.ttf", styleName: null }] })];
    responder = backend((m, p) => { if (m === "comparison.get" && p.id === "c2") throw new Err("Core call failed.", "That comparison is corrupt."); });
    render(<Comparison />);
    await click(await screen.findByText("Comparison 1"));
    await screen.findByText("Roboto.ttf");
    await click(screen.getByText("Comparison 2"));
    await screen.findByText(/That comparison is corrupt/);
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
  });

  it("only the latest font search is shown, however slowly an older one answers", async () => {
    store = [seedCmp({ cards: [] })];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = backend((m, p) => {
      if (m !== "font.list") return undefined;
      if (p.query === "ro") return gate.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }] }));
      return { fonts: [{ id: "new", fileName: "NEW-RESULT.ttf" }] };
    });
    await openFirst();
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await sleep(350);                                     // the "ro" search is now in flight (and stuck)
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await screen.findByText("NEW-RESULT.ttf");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();
    expect(screen.getByText("NEW-RESULT.ttf")).toBeTruthy();
  });
});

describe("Comparison - failures are shown, not swallowed", () => {
  it("a failed 'New comparison' is shown even though no comparison is open", async () => {
    responder = backend((m) => { if (m === "comparison.create") throw new Err("Core call failed.", "The database is read-only."); });
    render(<Comparison />);
    await screen.findByText("Comparison Studio");
    await click(screen.getByLabelText("New comparison"));
    await screen.findByText(/The database is read-only/);
  });

  it("a failed list at start-up is shown", async () => {
    responder = backend((m) => { if (m === "comparison.list") throw new Error("The core process is not running."); });
    render(<Comparison />);
    await screen.findByText(/The core process is not running/);
  });

  it("a failed add / remove / mode change / override save is shown", async () => {
    store = [seedCmp()];
    await openFirst();
    responder = backend((m) => { if (m === "comparison.removeFont") throw new Err("Core call failed.", "Card is locked."); });
    await click(screen.getByLabelText("Remove from comparison"));
    await screen.findByText(/Card is locked/);

    responder = backend((m) => { if (m === "comparison.update") throw new Error("disk full"); });
    await click(screen.getByText("Multi"));
    await screen.findByText(/disk full/);

    responder = backend((m) => { if (m === "comparison.setOverrides") throw new Error("override refused"); });
    await click(screen.getByLabelText("Override this card"));
    await screen.findByText(/override refused/, undefined, { timeout: 2000 });
  });

  it("a failed save of typed text is shown", async () => {
    store = [seedCmp()];
    await openFirst();
    responder = backend((m) => { if (m === "comparison.update") throw new Err("Core call failed.", "No space left."); });
    await change(screen.getByPlaceholderText("Sample text…"), "x");
    await screen.findByText(/No space left/, undefined, { timeout: 2000 });
  });

  it("a failed font search is shown instead of an endless 'Searching…'", async () => {
    store = [seedCmp({ cards: [] })];
    await openFirst();
    responder = backend((m) => { if (m === "font.list") throw new Error("search index is rebuilding"); });
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await screen.findByText(/search index is rebuilding/, undefined, { timeout: 2000 });
    expect(screen.queryByText("Searching…")).toBeNull();
  });
});

describe("Comparison - save as template", () => {
  it("asks for a name in the page (a desktop webview may not support window.prompt), saves, and confirms", async () => {
    store = [seedCmp()];
    const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
    await openFirst();
    await click(screen.getByText("Save as template"));
    await change(screen.getByPlaceholderText("Template name"), "Poster headline");
    await click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(named("template.saveFromComparison")[0].params).toEqual({ name: "Poster headline", comparisonId: "c1" }));
    await screen.findByText(/Saved as template “Poster headline”/);
    expect(prompt).not.toHaveBeenCalled();
  });

  it("saves nothing when the name is empty, and shows a failure", async () => {
    store = [seedCmp()];
    await openFirst();
    await click(screen.getByText("Save as template"));
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    responder = backend((m) => { if (m === "template.saveFromComparison") throw new Err("Core call failed.", "A template with that name exists."); });
    await change(screen.getByPlaceholderText("Template name"), "Dup");
    await click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/A template with that name exists/);
  });
});
