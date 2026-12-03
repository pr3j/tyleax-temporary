import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup, within } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
let responder: (method: string, params: any) => any;

vi.mock("../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }),
    onCoreEvent: vi.fn(async () => () => undefined),
  };
});

// The real hook loads font bytes into the browser; here a font "loads" as face-<id>.
vi.mock("../core/useFontFace", () => ({
  useFontFace: (fontId: string | null) => {
    const failed = !!fontId && ((globalThis as any).__failedFonts as Set<string> | undefined)?.has(fontId) === true;
    return { fontFamily: fontId && !failed ? `face-${fontId}` : null, loading: false, failed };
  },
}));

import { Curate } from "./Curate";
import { SettingsProvider } from "../core/useSettings";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const TAXONOMY = {
  categories: [
    { key: "1", name: "Sans Serif - Modern", folder: "01_Sans_Modern", color: "#00ff88", suggest: { engine: ["sans"], languages: [] } },
    { key: "3", name: "Serif - Editorial", folder: "03_Serif_Editorial", color: "#ff6b6b", suggest: { engine: ["serif"], languages: [] } },
    { key: "9", name: "Arabic & Persian", folder: "09_Arabic_Persian", color: "#aa96da", suggest: { engine: [], languages: ["persian"] } },
  ],
  tiers: [
    { key: "1", name: "Favorite - Use Often", folder: "A_Favorite" },
    { key: "2", name: "Primary - Professional", folder: "B_Primary" },
    { key: "3", name: "Secondary - Occasional", folder: "C_Secondary" },
  ],
  uncertainFolder: "REVIEW_LATER",
};

const FAMILIES = [
  { id: "a1", name: "Alpha", fontCount: 3 },
  { id: "b1", name: "Beta", fontCount: 1 },
  { id: "g1", name: "Gamma", fontCount: 1 },
];
const font = (id: string, styleName: string, weight: number, isItalic = false) =>
  ({ id, styleName, weight, isItalic, fileName: `${id}.ttf`, format: "ttf", filePath: `/lib/${id}.ttf` });
const DETAIL: Record<string, any> = {
  a1: { id: "a1", name: "Alpha", fonts: [font("a-300", "Light", 300), font("a-400", "Regular", 400), font("a-700", "Bold", 700)],
    engine: { category: "sans", language: "latin", categoryName: "Sans Serif" }, suggestedCategoryKey: "1" },
  b1: { id: "b1", name: "Beta", fonts: [font("b-400", "Regular", 400)],
    engine: { category: "script", language: "latin", categoryName: "Script" }, suggestedCategoryKey: null },
  g1: { id: "g1", name: "Gamma", fonts: [font("g-400", "Regular", 400)],
    engine: { category: "serif", language: "latin", categoryName: "Serif" }, suggestedCategoryKey: "3" },
};

type Dec = { status: string; categoryKey?: string | null; tierKey?: string | null } | null;
let decisions: Record<string, Dec>;

function statusOf(id: string) { return decisions[id]?.status ?? "undecided"; }
function listing(filter: string, query: string) {
  const counts = { total: FAMILIES.length, decided: 0, uncertain: 0, undecided: 0 } as Record<string, number>;
  const items: any[] = [];
  for (const f of FAMILIES) {
    const st = statusOf(f.id); counts[st]++;
    if (filter !== "all" && st !== filter) continue;
    if (query && !f.name.toLowerCase().includes(query.toLowerCase())) continue;
    const d = decisions[f.id];
    items.push({ ...f, status: st, categoryKey: d?.categoryKey ?? null, tierKey: d?.tierKey ?? null });
  }
  return { items, counts };
}

/** A small stateful stand-in for the core, so decisions, undo and counts behave like the real thing. */
function backend(extra?: (m: string, p: any) => any) {
  return (method: string, params: any) => {
    const r = extra?.(method, params); if (r !== undefined) return r;
    switch (method) {
      case "curation.getTaxonomy": return TAXONOMY;
      case "curation.list": return listing(params.filter, params.query);
      case "curation.family": return { ...DETAIL[params.familyId], decision: decisions[params.familyId] ?? null };
      case "curation.set": {
        const previous = decisions[params.familyId] ?? null;
        if (params.decision === null) delete decisions[params.familyId]; else decisions[params.familyId] = params.decision;
        return { familyId: params.familyId, previous };
      }
      case "curation.setMany": {
        const results = params.decisions.map((d: any) => {
          const previous = decisions[d.familyId] ?? null;
          if (d.decision === null) delete decisions[d.familyId]; else decisions[d.familyId] = d.decision;
          return { familyId: d.familyId, previous };
        });
        return { results };
      }
      case "organizer.moveFamilies":
        return { moved: params.familyIds.map((id: string) => ({ fontId: `f-${id}`, from: `/lib/${id}.ttf`, to: `/lib/moved/${id}.ttf`, transactionId: `txn-${id}-${++moveCounter}` })), skipped: [], unplaced: [], leftInPlace: [] };
      case "timemachine.undo": return { id: params.id };
      case "curation.summary": {
        const perCategory: Record<string, number> = {};
        for (const d of Object.values(decisions)) if (d?.status === "decided" && d.categoryKey) perCategory[d.categoryKey] = (perCategory[d.categoryKey] ?? 0) + 1;
        return { counts: listing("all", "").counts, perCategory, perTier: {} };
      }
      default: return {};
    }
  };
}

let moveCounter = 0;
const named = (m: string) => calls.filter((c) => c.method === m);
const press = async (key: string, extra: Record<string, any> = {}) => { await act(async () => { fireEvent.keyDown(window, { key, ...extra }); }); };
const name = () => screen.getByTestId("family-name").textContent;

const renderCurate = (props: Partial<React.ComponentProps<typeof Curate>> = {}) =>
  render(<SettingsProvider><Curate libraryId="lib-a" onReview={() => undefined} {...props} /></SettingsProvider>);

/** Renders and waits until the first family's preview is on screen. */
async function open(props: Partial<React.ComponentProps<typeof Curate>> = {}) {
  const onReview = vi.fn();
  renderCurate({ onReview, ...props });
  await screen.findByTestId("family-name");
  await screen.findByTestId("preview-english");
  return { onReview };
}
const savedSets = () => named("curation.set").map((c) => c.params);

beforeEach(() => {
  cleanup(); calls.length = 0; decisions = {};
  responder = backend();
});

describe("Curate - the queue", () => {
  it("loads the taxonomy, the queue and the progress, and shows the first family", async () => {
    await open();
    expect(named("curation.getTaxonomy").length).toBe(1);
    expect(named("curation.list")[0].params).toEqual({ libraryId: "lib-a", filter: "undecided", query: "" });
    expect(name()).toBe("Alpha");
    expect(screen.getByTestId("queue-position").textContent).toBe("1 of 3");
    expect(screen.getByTestId("progress-text").textContent).toMatch(/0 of 3 decided/);
    expect(screen.getByTestId("category-1").textContent).toMatch(/Sans Serif - Modern/);
  });

  it("warms up the NEXT family while you look at this one", async () => {
    await open();
    await waitFor(() => expect(named("curation.family").some((c) => c.params.familyId === "b1")).toBe(true));
  });

  it("filter and search change what is asked of the core (search is debounced)", async () => {
    await open();
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await waitFor(() => expect(named("curation.list").at(-1)!.params.filter).toBe("all"));
    await act(async () => { fireEvent.change(screen.getByLabelText("Search families"), { target: { value: "gam" } }); });
    expect(named("curation.list").some((c) => c.params.query === "gam")).toBe(false); // not on every keystroke
    await waitFor(() => expect(named("curation.list").at(-1)!.params).toEqual({ libraryId: "lib-a", filter: "all", query: "gam" }));
    await waitFor(() => expect(name()).toBe("Gamma"));
  });

  it("says so when there is nothing to curate", async () => {
    decisions = { a1: { status: "decided", categoryKey: "1" }, b1: { status: "decided", categoryKey: "1" }, g1: { status: "decided", categoryKey: "3" } };
    renderCurate({ onReview: () => undefined });
    expect((await screen.findByTestId("queue-empty")).textContent).toMatch(/Every family in this library has been decided/);
  });
});

describe("Curate - deciding with the keyboard", () => {
  it("category key then tier key saves the decision at once and moves on to the next family", async () => {
    await open();
    await press("1");
    expect(screen.getByTestId("tier-stage")).toBeTruthy();                  // stage B
    expect(screen.getByTestId("destination").textContent).toMatch(/01_Sans_Modern \/ … \/ Alpha/);
    await press("2");
    await waitFor(() => expect(savedSets().length).toBe(1));
    expect(savedSets()[0]).toEqual({ familyId: "a1", decision: { status: "decided", categoryKey: "1", tierKey: "2" } });
    expect(name()).toBe("Beta");
    await waitFor(() => expect(screen.getByTestId("progress-text").textContent).toMatch(/1 of 3 decided/));
    expect(screen.getByTestId("category-1").textContent).toMatch(/1$/);     // the count beside the category
  });

  it("Enter takes the engine's suggestion; Enter again files it with no tier", async () => {
    await open();
    expect(screen.getByTestId("engine-suggestion").textContent).toMatch(/Engine suggests Sans Serif - Modern/);
    expect(screen.getByTestId("category-1").getAttribute("data-suggested")).toBe("true");
    expect(screen.getByTestId("category-3").getAttribute("data-suggested")).toBe("false");
    await press("Enter");
    expect(screen.getByTestId("tier-stage")).toBeTruthy();
    await press("Enter");
    await waitFor(() => expect(savedSets().length).toBe(1));
    expect(savedSets()[0]).toEqual({ familyId: "a1", decision: { status: "decided", categoryKey: "1" } }); // no tierKey at all
    expect(name()).toBe("Beta");
  });

  it("Enter does nothing when the engine has no matching category to suggest", async () => {
    await open();
    await press("ArrowRight");
    await waitFor(() => expect(name()).toBe("Beta"));
    await screen.findByText(/no matching category of yours/);
    await press("Enter");
    expect(screen.queryByTestId("tier-stage")).toBeNull();
    expect(savedSets().length).toBe(0);
  });

  it("Escape goes back from the tier stage without saving anything", async () => {
    await open();
    await press("3");
    expect(screen.getByTestId("tier-stage")).toBeTruthy();
    await press("Escape");
    expect(screen.queryByTestId("tier-stage")).toBeNull();
    expect(savedSets().length).toBe(0);
    expect(name()).toBe("Alpha");
  });

  it("a key that is no category of yours does nothing", async () => {
    await open();
    await press("7");
    expect(screen.queryByTestId("tier-stage")).toBeNull();
    await press("1");
    await press("9"); // 9 is a category, not a tier, once you are in stage B
    expect(savedSets().length).toBe(0);
    expect(screen.getByTestId("tier-stage")).toBeTruthy();
  });

  it("Space skips: nothing is written and the next family appears", async () => {
    await open();
    await press(" ");
    expect(name()).toBe("Beta");
    expect(savedSets().length).toBe(0);
  });

  it("/ marks the family 'not sure' and moves on", async () => {
    await open();
    await press("/");
    await waitFor(() => expect(savedSets().length).toBe(1));
    expect(savedSets()[0]).toEqual({ familyId: "a1", decision: { status: "uncertain" } });
    expect(name()).toBe("Beta");
    await waitFor(() => expect(screen.getByTestId("progress-text").textContent).toMatch(/1 not sure/));
  });

  it("← and → move between families without deciding anything", async () => {
    await open();
    await press("ArrowRight"); await press("ArrowRight");
    expect(name()).toBe("Gamma");
    await press("ArrowRight");
    expect(name()).toBe("Gamma");               // stops at the end
    await press("ArrowLeft");
    expect(name()).toBe("Beta");
    expect(savedSets().length).toBe(0);
  });

  it("is deaf to shortcuts while typing in a text box (typing '1' in search is not a category)", async () => {
    await open();
    const search = screen.getByLabelText("Search families");
    await act(async () => { fireEvent.keyDown(search, { key: "1" }); fireEvent.keyDown(search, { key: " " }); fireEvent.keyDown(search, { key: "/" }); });
    expect(screen.queryByTestId("tier-stage")).toBeNull();
    expect(savedSets().length).toBe(0);
    expect(name()).toBe("Alpha");
  });

  it("is deaf to every shortcut while another tab is showing (active=false)", async () => {
    const onReview = vi.fn();
    renderCurate({ active: false, onReview });
    await screen.findByTestId("family-name");
    await press("1"); await press("/"); await press(" "); await press("w");
    expect(screen.queryByTestId("tier-stage")).toBeNull();
    expect(savedSets().length).toBe(0);
    expect(name()).toBe("Alpha");
    expect(screen.getByTestId("preview").getAttribute("data-mode")).toBe("normal");
  });

  it("clicking works too, and never leaves keyboard focus on a button (Space would 'click' it again)", async () => {
    await open();
    const category = screen.getByTestId("category-3");
    const prevented = !fireEvent.mouseDown(category);   // fireEvent returns false when preventDefault() was called
    expect(prevented).toBe(true);
    await act(async () => { fireEvent.click(category); });
    await act(async () => { fireEvent.click(screen.getByTestId("tier-1")); });
    await waitFor(() => expect(savedSets().length).toBe(1));
    expect(savedSets()[0]).toEqual({ familyId: "a1", decision: { status: "decided", categoryKey: "3", tierKey: "1" } });
  });
});

describe("Curate - undo, redo, clearing, failures", () => {
  it("Ctrl+Z puts the previous decision back and returns to that family; Ctrl+Y redoes it", async () => {
    await open();
    await press("1"); await press("2");
    await waitFor(() => expect(name()).toBe("Beta"));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(name()).toBe("Alpha"));
    await waitFor(() => expect(savedSets().length).toBe(2));
    expect(savedSets()[1]).toEqual({ familyId: "a1", decision: null });          // before = no decision
    expect(decisions.a1).toBeUndefined();
    expect(screen.getByTestId("destination").textContent).toMatch(/Not decided yet/);

    await press("y", { ctrlKey: true });
    await waitFor(() => expect(savedSets().length).toBe(3));
    expect(savedSets()[2]).toEqual({ familyId: "a1", decision: { status: "decided", categoryKey: "1", tierKey: "2" } });
    expect(screen.getByTestId("destination").textContent).toMatch(/Filed in 01_Sans_Modern \/ B_Primary \/ Alpha/);
  });

  it("undo restores a PREVIOUS decision, not just 'none'", async () => {
    decisions = { a1: { status: "decided", categoryKey: "3", tierKey: "1" } };
    renderCurate({ onReview: () => undefined });
    await screen.findByTestId("family-name");
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await waitFor(() => expect(screen.getByTestId("queue-position").textContent).toBe("1 of 3"));
    await screen.findByTestId("preview-english");
    await press("1"); await press("2");        // re-file Alpha
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(savedSets().at(-1)).toEqual({ familyId: "a1", decision: { status: "decided", categoryKey: "3", tierKey: "1" } }));
  });

  it("Ctrl+Z with nothing to undo does nothing", async () => {
    await open();
    await press("z", { ctrlKey: true });
    expect(savedSets().length).toBe(0);
  });

  it("shows where the family is filed, and Clear removes the decision", async () => {
    decisions = { a1: { status: "decided", categoryKey: "1", tierKey: "2" } };
    renderCurate({ onReview: () => undefined });
    await screen.findByTestId("family-name");
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await screen.findByText(/Filed in/);
    expect(screen.getByTestId("destination").textContent).toMatch(/01_Sans_Modern \/ B_Primary \/ Alpha/);
    await act(async () => { fireEvent.click(within(screen.getByTestId("destination")).getByText("Clear")); });
    await waitFor(() => expect(savedSets().at(-1)).toEqual({ familyId: "a1", decision: null }));
    expect(name()).toBe("Alpha");                                   // Clear does not move on
    expect(screen.getByTestId("destination").textContent).toMatch(/Not decided yet/);
  });

  it("a decision the core refuses is reported and rolled back - it is never shown as saved", async () => {
    responder = backend((m, p) => { if (m === "curation.set") throw new Err("Core call failed.", `Unknown category "${p.decision?.categoryKey}".`); });
    await open();
    await press("1"); await press("2");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be saved.*Unknown category "1"/));
    await waitFor(() => expect(name()).toBe("Alpha"));              // taken back to the family that failed
    expect(screen.getByTestId("destination").textContent).toMatch(/Not decided yet/);
    await press("z", { ctrlKey: true });                            // the failed decision is not on the undo stack
    expect(savedSets().length).toBe(1);
  });
});

describe("Curate - the end of the queue", () => {
  it("shows 'all done' once everything is decided, and offers the review", async () => {
    const { onReview } = await open();
    for (const k of ["1", "3", "9"]) { await press(k); await press("Enter"); }
    await screen.findByTestId("queue-done");
    expect(screen.getByTestId("queue-done").textContent).toMatch(/3 of 3 families decided/);
    await act(async () => { fireEvent.click(within(screen.getByTestId("queue-done")).getByText(/Review & apply my decisions/)); });
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Z works from the 'all done' screen: it takes you back to the last family you decided", async () => {
    await open();
    for (const k of ["1", "3", "9"]) { await press(k); await press("Enter"); }
    await screen.findByTestId("queue-done");
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(screen.queryByTestId("queue-done")).toBeNull());
    expect(name()).toBe("Gamma");
    await waitFor(() => expect(savedSets().at(-1)).toEqual({ familyId: "g1", decision: null }));
    expect(screen.getByTestId("destination").textContent).toMatch(/Not decided yet/);
  });

  it("skipped families are not nagged about, but can be gone through again", async () => {
    await open();
    await press(" ");                                               // skip Alpha
    await press("1"); await press("Enter");                         // Beta
    await press("3"); await press("Enter");                         // Gamma
    await screen.findByTestId("queue-done");                        // Alpha was skipped, so it does not come round again…
    expect(screen.getByTestId("queue-done").textContent).toMatch(/1 skipped or marked “not sure” still waiting/);
    await act(async () => { fireEvent.click(screen.getByText(/Go through the 1 left/)); });
    expect(name()).toBe("Alpha");                                   // …until you ask for it
  });
});

describe("Curate - a style that cannot be loaded", () => {
  it("says so, instead of showing a fallback font as if it were the real one", async () => {
    (globalThis as any).__failedFonts = new Set(["a-300"]);
    try {
      await open();
      const notes = await screen.findAllByText(/could not be loaded - the text above is a fallback font/);
      expect(notes.length).toBeGreaterThan(0);
      expect(screen.getByTestId("preview-english").getAttribute("data-font-family")).toBe("");
    } finally {
      (globalThis as any).__failedFonts = new Set();
    }
  });

  it("shows no such note when the fonts load", async () => {
    await open();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });
});

describe("Curate - previews", () => {
  it("shows the family in its own fonts and auto-cycles through the styles", async () => {
    await open();
    expect(screen.getByTestId("preview-style").textContent).toMatch(/Light · 300 · 1\/3/);
    expect(screen.getByTestId("preview-english").getAttribute("data-font-family")).toBe("face-a-300");
    expect(screen.getByTestId("preview-persian").getAttribute("dir")).toBe("rtl");
    for (let i = 0; i < 4; i++) await press("]");                   // 1000 → 200 ms
    await waitFor(() => expect(screen.getByTestId("preview-style").textContent).toMatch(/2\/3/));
    expect(screen.getByTestId("preview-english").getAttribute("data-font-family")).toBe("face-a-400");
  });

  it("↑ ↓ step through the styles by hand", async () => {
    await open();
    await press("ArrowDown");
    expect(screen.getByTestId("preview-style").textContent).toMatch(/Regular · 400 · 2\/3/);
    await press("ArrowUp"); await press("ArrowUp");
    expect(screen.getByTestId("preview-style").textContent).toMatch(/Bold · 700 · 3\/3/);   // wraps round
  });

  it("W: weight stress test - heaviest as headline, lightest as small text, Persian paragraph RTL; W again goes back", async () => {
    await open();
    await press("w");
    expect(screen.getByTestId("preview").getAttribute("data-mode")).toBe("weight");
    expect(screen.getByTestId("weight-headline").textContent).toBe("Breaking Headlines Daily");
    expect(screen.getByTestId("weight-headline").getAttribute("data-font-family")).toBe("face-a-700");
    expect(screen.getByTestId("weight-body").getAttribute("data-font-family")).toBe("face-a-400");
    expect(screen.getByTestId("weight-micro").getAttribute("data-font-family")).toBe("face-a-300");
    expect(screen.getByTestId("weight-micro").textContent).toMatch(/Button · Link · Metadata/);
    expect(screen.getByTestId("weight-persian").getAttribute("dir")).toBe("rtl");
    await press("w");
    expect(screen.getByTestId("preview").getAttribute("data-mode")).toBe("normal");
  });

  it("L: logo test with FontFlow's default text, editable - and typing in it does not trigger shortcuts", async () => {
    await open();
    await press("l");
    expect(screen.getByTestId("logo-latin").textContent).toBe("PARSEGAN");
    expect(screen.getByTestId("logo-persian").textContent).toBe("پارسگان");
    const input = screen.getByLabelText("Logo text");
    await act(async () => { fireEvent.change(input, { target: { value: "Dahgan" } }); });
    expect(screen.getByTestId("logo-latin").textContent).toBe("Dahgan");
    await act(async () => { fireEvent.keyDown(input, { key: "w" }); fireEvent.keyDown(input, { key: "1" }); });
    expect(screen.getByTestId("preview").getAttribute("data-mode")).toBe("logo");
    expect(screen.queryByTestId("tier-stage")).toBeNull();
  });

  it("P: Persian stress test is right-to-left", async () => {
    await open();
    await press("p");
    expect(screen.getByTestId("preview").getAttribute("data-mode")).toBe("persian");
    expect(screen.getByTestId("persian-stress").getAttribute("dir")).toBe("rtl");
  });
});

describe("Curate - categories & tiers editor", () => {
  it("saves your edits and the palette uses the new names", async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByText("Categories & tiers")); });
    const dialog = await screen.findByRole("dialog");
    await act(async () => { fireEvent.change(within(dialog).getByLabelText("Category 1 name"), { target: { value: "Clean Sans" } }); });
    responder = backend((m, p) => { if (m === "curation.setTaxonomy") return p.taxonomy; });
    await act(async () => { fireEvent.click(within(dialog).getByText("Save")); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(named("curation.setTaxonomy")[0].params.taxonomy.categories[0].name).toBe("Clean Sans");
    await waitFor(() => expect(screen.getByTestId("category-1").textContent).toMatch(/Clean Sans/));
  });

  it("shows the core's own reason when it refuses (e.g. removing a category in use) and stays open", async () => {
    responder = backend((m) => { if (m === "curation.setTaxonomy") throw new Err("Core call failed.", 'Category 3 "Serif - Editorial" still has 4 families filed under it.'); });
    await open();
    await act(async () => { fireEvent.click(screen.getByText("Categories & tiers")); });
    const dialog = await screen.findByRole("dialog");
    await act(async () => { fireEvent.click(within(dialog).getByLabelText("Remove category 2")); });
    await act(async () => { fireEvent.click(within(dialog).getByText("Save")); });
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toMatch(/still has 4 families filed under it/));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the keyboard shortcuts are off while the editor is open", async () => {
    await open();
    await act(async () => { fireEvent.click(screen.getByText("Categories & tiers")); });
    await screen.findByRole("dialog");
    await press("1"); await press("/");
    expect(savedSets().length).toBe(0);
    expect(screen.queryByTestId("tier-stage")).toBeNull();
  });
});

describe("Curate - hand-off to the Organizer", () => {
  it("'Review & apply my decisions' tells the Organizer", async () => {
    const { onReview } = await open();
    await act(async () => { fireEvent.click(screen.getAllByText(/Review & apply my decisions/)[0]); });
    expect(onReview).toHaveBeenCalledTimes(1);
  });
});

// ── Batch: deciding several families at once ─────────────────────────────────────────────────────────────────────────

const savedBatches = () => named("curation.setMany").map((c) => c.params.decisions);
const rowOf = (family: string) => screen.getByTestId(`batch-row-${family}`);
const check = async (family: string) => { await act(async () => { fireEvent.click(within(rowOf(family)).getByRole("checkbox")); }); };
const chooseFor = async (category: string, tier = "") => {
  await act(async () => { fireEvent.change(screen.getByLabelText("Category for the selected"), { target: { value: category } }); });
  await act(async () => { fireEvent.change(screen.getByLabelText("Tier for the selected"), { target: { value: tier } }); });
};
const openBatch = async () => { await open(); await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Batch/ })); }); await screen.findByTestId("batch-panel"); };

describe("Curate - batch", () => {
  it("opens a list of the families in this view, in place of the one-at-a-time card", async () => {
    await openBatch();
    expect(screen.queryByTestId("family-name")).toBeNull();
    expect(["a1", "b1", "g1"].map((id) => rowOf(id).textContent)).toEqual([expect.stringContaining("Alpha"), expect.stringContaining("Beta"), expect.stringContaining("Gamma")]);
    expect((screen.getByRole("button", { name: /Set .*families?/ }) as HTMLButtonElement).disabled).toBe(true);   // nothing selected yet
  });

  it("shows where each family is currently filed", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3", tierKey: "1" } };
    await open();
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Batch/ })); });
    await waitFor(() => expect(rowOf("b1").textContent).toMatch(/03_Serif_Editorial \/ A_Favorite \/ Beta/));
    expect(rowOf("a1").textContent).toMatch(/not decided/i);
  });

  it("sets category and tier for every selected family in ONE saved step", async () => {
    await openBatch();
    await check("a1"); await check("g1");
    await chooseFor("1", "2");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));
    expect(savedBatches()[0]).toEqual([
      { familyId: "a1", decision: { status: "decided", categoryKey: "1", tierKey: "2" } },
      { familyId: "g1", decision: { status: "decided", categoryKey: "1", tierKey: "2" } },
    ]);
    expect(savedSets()).toEqual([]);                                                   // not one request per family
    expect(rowOf("a1").textContent).toMatch(/01_Sans_Modern \/ B_Primary \/ Alpha/);
    expect(rowOf("b1").textContent).toMatch(/not decided/i);                           // the unselected one is untouched
    expect(screen.getByTestId("progress-text").textContent).toMatch(/2 of 3 decided/);
  });

  it("a category without a tier sends no tier", async () => {
    await openBatch();
    await check("b1");
    await chooseFor("3");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 1 family/ })); });
    await waitFor(() => expect(savedSets()).toHaveLength(1));                          // a batch of one is just a single save
    expect(savedSets()[0]).toEqual({ familyId: "b1", decision: { status: "decided", categoryKey: "3" } });
    expect(savedBatches()).toEqual([]);
  });

  it("can mark the selected families not sure, or clear their decisions", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3" } };
    await open();
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Batch/ })); });
    await screen.findByTestId("batch-row-b1");
    await check("a1"); await check("b1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Mark 2 as not sure/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));
    expect(savedBatches()[0]).toEqual([{ familyId: "a1", decision: { status: "uncertain" } }, { familyId: "b1", decision: { status: "uncertain" } }]);
    await check("a1"); await check("b1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Clear 2 decisions/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(2));
    expect(savedBatches()[1]).toEqual([{ familyId: "a1", decision: null }, { familyId: "b1", decision: null }]);
  });

  it("\"select all\" takes exactly what the search shows, and \"none\" lets go", async () => {
    await openBatch();
    await act(async () => { fireEvent.change(screen.getByLabelText("Search families"), { target: { value: "Al" } }); });
    await waitFor(() => expect(screen.queryByTestId("batch-row-b1")).toBeNull());
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Select all shown" })); });
    expect(screen.getByText(/1 selected/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Select none" })); });
    expect(screen.getByText(/0 selected/)).toBeTruthy();
  });

  it("clears the selection after applying, so a second click cannot apply the same thing twice", async () => {
    await openBatch();
    await check("a1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 1 family/ })); });
    expect(screen.getByText(/0 selected/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Set .*families?/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("one undo reverts the whole batch, and redo puts it back", async () => {
    decisions = { g1: { status: "decided", categoryKey: "3" } };
    await open();
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } }); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Batch/ })); });
    await screen.findByTestId("batch-row-g1");
    await check("a1"); await check("g1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(2));
    const g1Before = { status: "decided", categoryKey: "3", tierKey: null };            // as the queue listing reports it
    expect(savedBatches()[1]).toEqual([{ familyId: "a1", decision: null }, { familyId: "g1", decision: g1Before }]);
    expect(decisions.a1).toBeUndefined();
    expect(decisions.g1).toEqual(g1Before);
    expect(rowOf("a1").textContent).toMatch(/not decided/i);
    expect(rowOf("g1").textContent).toMatch(/03_Serif_Editorial \/ Gamma/);               // every family in the batch is back, not just the first

    await press("y", { ctrlKey: true });                                              // redo, from the keyboard
    await waitFor(() => expect(savedBatches()).toHaveLength(3));
    expect(decisions.a1).toEqual({ status: "decided", categoryKey: "1" });
  });

  it("if the core refuses the batch, NOTHING changes on screen, the reason is shown, and there is nothing to undo", async () => {
    responder = backend((m) => { if (m === "curation.setMany") throw new Err("nope", "Unknown category \"1\".", "Check the taxonomy."); return undefined; });
    await openBatch();
    await check("a1"); await check("b1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be saved/));
    expect(rowOf("a1").textContent).toMatch(/not decided/i);
    expect(rowOf("b1").textContent).toMatch(/not decided/i);
    expect(screen.getByTestId("progress-text").textContent).toMatch(/0 of 3 decided/);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();                                  // and no "Set 2 families…" success line is left standing
  });

  it("a new decision after an undo ends the redo (you cannot redo over newer work)", async () => {
    await openBatch();
    await check("a1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 1 family/ })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); });
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(false);
    await check("b1"); await check("g1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a family you ticked but a narrower search has hidden is NOT part of the batch", async () => {
    await openBatch();
    await check("a1"); await check("b1");
    await act(async () => { fireEvent.change(screen.getByLabelText("Search families"), { target: { value: "Al" } }); });
    await waitFor(() => expect(screen.queryByTestId("batch-row-b1")).toBeNull());
    expect(screen.getByText(/1 selected/)).toBeTruthy();
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 1 family/ })); });
    await waitFor(() => expect(savedSets()).toHaveLength(1));
    expect(savedSets()[0].familyId).toBe("a1");
    expect(savedBatches()).toEqual([]);
    expect(decisions.b1).toBeUndefined();
  });

  it("\"Set\" waits for a category - ticking families alone is not enough", async () => {
    await openBatch();
    await check("a1");
    const set = screen.getByRole("button", { name: /Set 1 family/ }) as HTMLButtonElement;
    expect(set.disabled).toBe(true);
    await act(async () => { fireEvent.click(set); });
    expect(named("curation.set")).toHaveLength(0);
    expect(named("curation.setMany")).toHaveLength(0);
    await chooseFor("1");
    expect(set.disabled).toBe(false);
  });

  it("the number keys do not decide anything while the batch list is open (but do once it is closed)", async () => {
    await openBatch();
    await press("1"); await press("2");
    expect(named("curation.set")).toHaveLength(0);
    expect(named("curation.setMany")).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Back to one at a time" })); });
    await screen.findByTestId("family-name");
    await press("1"); await press("2");                                              // positive control: the same keys now work
    await waitFor(() => expect(savedSets()).toHaveLength(1));
  });

  it("closing the batch list goes back to a family that still needs a decision", async () => {
    await openBatch();
    await check("a1"); await check("b1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Back to one at a time" })); });
    await screen.findByTestId("family-name");
    expect(name()).toBe("Gamma");
  });
});

describe("batch selection limit", () => {
  it("never selects more than the core accepts in one batch", async () => {
    const { MAX_BATCH_SELECTION, selectUpTo } = await import("../components/curate/BatchPanel");
    const ids = Array.from({ length: MAX_BATCH_SELECTION + 10 }, (_, i) => `f${i}`);
    expect(selectUpTo(ids).size).toBe(MAX_BATCH_SELECTION);
    expect([...selectUpTo(ids)][0]).toBe("f0");
    expect(selectUpTo(["a", "b"]).size).toBe(2);
  });
});

// ── Compare: the family on screen beside one you already know ───────────────────────────────────────────────────────

const openCompare = async () => {
  await open();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Compare/ })); });
  await screen.findByTestId("compare-panel");
};
const pick = async (id: string) => { const button = await screen.findByTestId(`compare-pick-${id}`); await act(async () => { fireEvent.click(button); }); };
const familyOf = (testId: string) => screen.getByTestId(testId).getAttribute("data-font-family");

describe("Curate - compare", () => {
  it("opens beside the preview and offers the families you have already filed, asking the core only for those", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3", tierKey: "1" } };
    await openCompare();
    await screen.findByTestId("compare-pick-b1");
    expect(screen.getByTestId("compare-pick-b1").textContent).toMatch(/Beta/);
    expect(screen.getByTestId("compare-pick-b1").textContent).toMatch(/03_Serif_Editorial \/ A_Favorite/);
    expect(screen.queryByTestId("compare-pick-g1")).toBeNull();                       // not filed yet, so not a quick pick
    const asked = named("curation.list").filter((c) => c.params.filter === "decided");
    expect(asked.at(-1)!.params).toEqual({ libraryId: "lib-a", filter: "decided", query: "" });
    expect(screen.getByTestId("family-name").textContent).toBe("Alpha");               // the normal preview is still there
  });

  it("shows both families in the same sample text, each in its own font", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3" } };
    await openCompare();
    await pick("b1");
    await waitFor(() => expect(familyOf("compare-reference")).toBe("face-b-400"));
    expect(familyOf("compare-current")).toBe("face-a-400");                           // the style closest to regular
    expect(screen.getByTestId("compare-current").textContent).toBe(screen.getByTestId("compare-reference").textContent);
    expect(screen.getByTestId("compare-reference-title").textContent).toMatch(/Beta/);
    expect(screen.getByTestId("compare-reference-title").textContent).toMatch(/03_Serif_Editorial/);
  });

  it("searches the whole library, and never offers the family you are looking at", async () => {
    await openCompare();
    await act(async () => { fireEvent.change(screen.getByLabelText("Compare with family"), { target: { value: "a" } }); });
    await screen.findByTestId("compare-pick-g1");
    expect(named("curation.list").at(-1)!.params).toEqual({ libraryId: "lib-a", filter: "all", query: "a" });
    expect(screen.getByTestId("compare-pick-b1")).toBeTruthy();
    expect(screen.queryByTestId("compare-pick-a1")).toBeNull();                       // "Alpha" matches "a" but is the current family
  });

  it("keeps the chosen reference while you move on to the next family", async () => {
    await openCompare();
    await act(async () => { fireEvent.change(screen.getByLabelText("Compare with family"), { target: { value: "Gam" } }); });
    await pick("g1");
    await waitFor(() => expect(familyOf("compare-reference")).toBe("face-g-400"));
    await press(" ");                                                                  // skip Alpha → Beta
    await waitFor(() => expect(name()).toBe("Beta"));
    await waitFor(() => expect(familyOf("compare-current")).toBe("face-b-400"));
    expect(familyOf("compare-reference")).toBe("face-g-400");
  });

  it("a stale answer to an earlier search never replaces the newer one", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    responder = backend((m, p) => {
      if (m === "curation.list" && p.query === "B") return firstGate.then(() => ({ items: [{ id: "b1", name: "Beta", fontCount: 1, status: "undecided", categoryKey: null, tierKey: null }], counts: {} }));
      return undefined;
    });
    await openCompare();
    const box = screen.getByLabelText("Compare with family");
    await act(async () => { fireEvent.change(box, { target: { value: "B" } }); });
    await waitFor(() => expect(named("curation.list").some((c) => c.params.query === "B")).toBe(true));
    await act(async () => { fireEvent.change(box, { target: { value: "Gam" } }); });
    await screen.findByTestId("compare-pick-g1");
    await act(async () => { releaseFirst(); await Promise.resolve(); });
    expect(screen.getByTestId("compare-pick-g1")).toBeTruthy();                       // still the newer search's results
    expect(screen.queryByTestId("compare-pick-b1")).toBeNull();
  });

  it("says so when the chosen family cannot be loaded, instead of showing an empty column", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3" } };
    responder = backend((m, p) => { if (m === "curation.family" && p.familyId === "b1") throw new Err("nope", "The family is gone."); return undefined; });
    await openCompare();
    await pick("b1");
    await waitFor(() => expect(screen.getByTestId("compare-error").textContent).toMatch(/could not be loaded/i));
    expect(screen.queryByTestId("compare-reference")).toBeNull();
  });

  it("closes again, and the button shows whether it is open", async () => {
    await openCompare();
    const button = screen.getByRole("button", { name: /^Compare/ });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { fireEvent.click(button); });
    expect(screen.queryByTestId("compare-panel")).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("false");
  });

  it("typing in its search box does not trigger the decision shortcuts", async () => {
    await openCompare();
    const box = screen.getByLabelText("Compare with family");
    await act(async () => { fireEvent.keyDown(box, { key: "1" }); });
    expect(named("curation.set")).toHaveLength(0);
    expect(screen.queryByTestId("tier-stage")).toBeNull();                            // no half-made decision (category stage → tier stage)
  });

  it("if you choose another family before the first has loaded, the LAST choice wins", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3" }, g1: { status: "decided", categoryKey: "1" } };
    let releaseBeta!: () => void;
    const betaGate = new Promise<void>((r) => { releaseBeta = r; });
    responder = backend((m, p) => (m === "curation.family" && p.familyId === "b1" ? betaGate.then(() => ({ ...DETAIL.b1, decision: decisions.b1 })) : undefined));
    await openCompare();
    await screen.findByTestId("compare-pick-g1");
    await pick("b1");
    await pick("g1");
    await waitFor(() => expect(familyOf("compare-reference")).toBe("face-g-400"));
    await act(async () => { releaseBeta(); await Promise.resolve(); });
    expect(familyOf("compare-reference")).toBe("face-g-400");                         // the slow first answer did not take over
  });

  it("a family that fails to load replaces the earlier one with the error - the old reference is not left under the new name", async () => {
    decisions = { b1: { status: "decided", categoryKey: "3" }, g1: { status: "decided", categoryKey: "1" } };
    responder = backend((m, p) => { if (m === "curation.family" && p.familyId === "g1") throw new Err("nope", "gone"); return undefined; });
    await openCompare();
    await pick("b1");
    await waitFor(() => expect(familyOf("compare-reference")).toBe("face-b-400"));
    await pick("g1");
    await waitFor(() => expect(screen.getByTestId("compare-error")).toBeTruthy());
    expect(screen.queryByTestId("compare-reference")).toBeNull();
  });

  it("offers at most eight families at a time", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `x${i}`, name: `Extra ${i}`, fontCount: 1, status: "decided", categoryKey: "1", tierKey: null }));
    responder = backend((m, p) => (m === "curation.list" && p.filter === "decided" ? { items: many, counts: {} } : undefined));
    await openCompare();
    await screen.findByTestId("compare-pick-x0");
    expect(screen.getAllByTestId(/^compare-pick-/)).toHaveLength(8);
  });

  it("typing quickly asks the core once, for what you ended up with", async () => {
    await openCompare();
    await waitFor(() => expect(named("curation.list").some((c) => c.params.filter === "decided")).toBe(true));   // the quick picks have been asked for
    const before = named("curation.list").length;
    const box = screen.getByLabelText("Compare with family");
    for (const text of ["G", "Ga", "Gam"]) {
      await act(async () => { fireEvent.change(box, { target: { value: text } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });          // a pause shorter than the delay, as real typing has
    }
    await screen.findByTestId("compare-pick-g1");
    const asked = named("curation.list").slice(before).map((c) => c.params.query);
    expect(asked).toEqual(["Gam"]);
  });
});

// ── Move files as I go (opt-in) ─────────────────────────────────────────────────────────────────────────────────────

let confirmAnswer = true;
const confirmSpy = vi.fn(() => confirmAnswer);
const MOVE_KEY = "ui.curate.moveAsYouGo";
const turnOnMoving = async () => { await act(async () => { fireEvent.click(screen.getByLabelText("Move files as I go")); }); };
const order = () => calls.map((c) => c.method).filter((m) => ["curation.set", "curation.setMany", "organizer.moveFamilies", "timemachine.undo"].includes(m));
const moves = () => named("organizer.moveFamilies").map((c) => c.params);
const decideAlpha = async () => { await press("1"); await press("2"); };               // category 1, tier 2
const movingOn = (extra?: (m: string, p: any) => any) => backend((m, p) => (m === "settings.getAll" ? { [MOVE_KEY]: "1" } : extra?.(m, p)));

describe("Curate - move files as I go", () => {
  beforeEach(() => { moveCounter = 0; confirmAnswer = true; confirmSpy.mockClear(); window.confirm = confirmSpy as unknown as typeof window.confirm; });

  it("is off by default: a decision is saved and no file moves", async () => {
    await open();
    expect((screen.getByLabelText("Move files as I go") as HTMLInputElement).checked).toBe(false);
    await decideAlpha();
    await waitFor(() => expect(savedSets()).toHaveLength(1));
    expect(named("organizer.moveFamilies")).toHaveLength(0);
  });

  it("asks first before turning on, and says what it does - saying no changes nothing", async () => {
    await open();
    confirmAnswer = false;
    await turnOnMoving();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect((confirmSpy.mock.calls[0] as unknown as string[])[0]).toMatch(/move that family's files straight away/i);
    expect((screen.getByLabelText("Move files as I go") as HTMLInputElement).checked).toBe(false);
    expect(named("settings.set").filter((c) => c.params.key === MOVE_KEY)).toHaveLength(0);
  });

  it("when on, a decision is saved FIRST and then that family's files are moved", async () => {
    await open();
    await turnOnMoving();
    await waitFor(() => expect(named("settings.set").some((c) => c.params.key === MOVE_KEY && c.params.value === "1")).toBe(true));
    await decideAlpha();
    await waitFor(() => expect(moves()).toHaveLength(1));
    expect(moves()[0]).toEqual({ libraryId: "lib-a", familyIds: ["a1"], confirm: true });
    expect(order()).toEqual(["curation.set", "organizer.moveFamilies"]);
    expect((await screen.findByTestId("move-notice")).textContent).toMatch(/Moved Alpha.*01_Sans_Modern \/ B_Primary \/ Alpha/);
  });

  it("remembers that it is on - and \"not sure\" moves too (to the review-later folder)", async () => {
    responder = movingOn();
    await open();
    await waitFor(() => expect((screen.getByLabelText("Move files as I go") as HTMLInputElement).checked).toBe(true));
    await press("/");
    await waitFor(() => expect(moves()).toHaveLength(1));
  });

  it("clearing a decision never moves files", async () => {
    decisions = { a1: { status: "decided", categoryKey: "1" } };
    responder = movingOn();
    await open();
    await act(async () => { fireEvent.change(screen.getByLabelText("Show"), { target: { value: "decided" } }); });
    await waitFor(() => expect(name()).toBe("Alpha"));
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Clear" })); });
    await waitFor(() => expect(savedSets().some((c) => c.decision === null)).toBe(true));
    expect(named("organizer.moveFamilies")).toHaveLength(0);
  });

  it("if the destination is taken, the decision stays saved and you are told which files stayed put", async () => {
    responder = movingOn((m) => (m === "organizer.moveFamilies"
      ? { moved: [], skipped: [], unplaced: [{ from: "/lib/a.ttf", to: "/lib/x/a.ttf", reason: "another file already has this name in the destination folder" }], leftInPlace: [] }
      : undefined));
    await open();
    await decideAlpha();
    const notice = await screen.findByTestId("move-notice");
    expect(notice.textContent).toMatch(/Alpha is filed, but 1 file was not moved/);
    expect(notice.textContent).toMatch(/already has this name/);
    expect(decisions.a1).toEqual({ status: "decided", categoryKey: "1", tierKey: "2" });
  });

  it("a file that cannot be moved right now is reported with its reason", async () => {
    responder = movingOn((m) => (m === "organizer.moveFamilies"
      ? { moved: [], skipped: [{ from: "/lib/a.ttf", to: "/lib/x/a.ttf", reason: "Move failed: the file is in use" }], unplaced: [], leftInPlace: [] }
      : undefined));
    await open();
    await decideAlpha();
    expect((await screen.findByTestId("move-notice")).textContent).toMatch(/could not be moved right now.*the file is in use/);
  });

  it("when everything is already in place it says so instead of staying silent", async () => {
    responder = movingOn((m) => (m === "organizer.moveFamilies" ? { moved: [], skipped: [], unplaced: [], leftInPlace: [] } : undefined));
    await open();
    await decideAlpha();
    expect((await screen.findByTestId("move-notice")).textContent).toMatch(/already in the right place/i);
  });

  it("if moving fails outright, the decision is NOT rolled back - the error says the files were not moved", async () => {
    responder = movingOn((m) => { if (m === "organizer.moveFamilies") throw new Err("nope", "Disk unplugged."); return undefined; });
    await open();
    await decideAlpha();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/decision is saved, but its files could not be moved/i));
    expect(decisions.a1).toBeDefined();
    expect(screen.getByTestId("progress-text").textContent).toMatch(/1 of 3 decided/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Batch/ })); });   // and the screen itself still shows it as filed
    expect((await screen.findByTestId("batch-row-a1")).textContent).toMatch(/01_Sans_Modern \/ B_Primary \/ Alpha/);
  });

  it("the notice about one family does not hang around after the next decision", async () => {
    responder = movingOn();
    await open();
    await decideAlpha();
    await screen.findByTestId("move-notice");
    await act(async () => { fireEvent.click(screen.getByLabelText("Move files as I go")); });         // off again
    await waitFor(() => expect((screen.getByLabelText("Move files as I go") as HTMLInputElement).checked).toBe(false));
    await press("/");                                                                                  // decide Beta without moving
    await waitFor(() => expect(savedSets()).toHaveLength(2));
    expect(screen.queryByTestId("move-notice")).toBeNull();
  });

  it("Undo puts the decision back AND moves the files back, newest move first", async () => {
    responder = movingOn((m) => (m === "organizer.moveFamilies"
      ? { moved: [{ fontId: "x1", from: "/l/1", to: "/n/1", transactionId: "t1" }, { fontId: "x2", from: "/l/2", to: "/n/2", transactionId: "t2" }], skipped: [], unplaced: [], leftInPlace: [] }
      : undefined));
    await open();
    await decideAlpha();
    await waitFor(() => expect(moves()).toHaveLength(1));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(named("timemachine.undo")).toHaveLength(2));
    expect(named("timemachine.undo").map((c) => c.params.id)).toEqual(["t2", "t1"]);
    expect(order()).toEqual(["curation.set", "organizer.moveFamilies", "curation.set", "timemachine.undo", "timemachine.undo"]);   // the decision first, then the files
    expect(decisions.a1).toBeUndefined();
  });

  it("Redo files it again and moves again; undoing THAT undoes the new move, not the old one", async () => {
    responder = movingOn();
    await open();
    await decideAlpha();
    await waitFor(() => expect(moves()).toHaveLength(1));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(named("timemachine.undo")).toHaveLength(1));
    await press("y", { ctrlKey: true });
    await waitFor(() => expect(moves()).toHaveLength(2));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(named("timemachine.undo")).toHaveLength(2));
    expect(named("timemachine.undo").map((c) => c.params.id)).toEqual(["txn-a1-1", "txn-a1-2"]);
  });

  it("a move that was already undone is never undone a second time", async () => {
    responder = movingOn();
    await open();
    await decideAlpha();
    await waitFor(() => expect(moves()).toHaveLength(1));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(named("timemachine.undo")).toHaveLength(1));
    await act(async () => { fireEvent.click(screen.getByLabelText("Move files as I go")); });   // turn moving OFF
    await waitFor(() => expect((screen.getByLabelText("Move files as I go") as HTMLInputElement).checked).toBe(false));
    await press("y", { ctrlKey: true });                                                           // redo: files stay where they are now
    await waitFor(() => expect(savedSets()).toHaveLength(3));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(savedSets()).toHaveLength(4));
    expect(named("timemachine.undo")).toHaveLength(1);                                             // still just the first one
  });

  it("Undo of a decision made while moving was off moves nothing back", async () => {
    await open();
    await decideAlpha();
    await waitFor(() => expect(savedSets()).toHaveLength(1));
    await turnOnMoving();
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(savedSets()).toHaveLength(2));
    expect(named("timemachine.undo")).toHaveLength(0);
  });

  it("if some files cannot be moved back, the decision is still undone and you are told", async () => {
    responder = movingOn((m) => { if (m === "timemachine.undo") throw new Err("nope", "Something now exists at the original location."); return undefined; });
    await open();
    await decideAlpha();
    await waitFor(() => expect(moves()).toHaveLength(1));
    await press("z", { ctrlKey: true });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/could not be moved back.*Time Machine/s));
    expect(decisions.a1).toBeUndefined();
  });

  it("a batch never moves files, and says where that happens instead", async () => {
    responder = movingOn();
    await openBatch();
    await check("a1"); await check("b1");
    await chooseFor("1");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Set 2 families/ })); });
    await waitFor(() => expect(savedBatches()).toHaveLength(1));
    expect(named("organizer.moveFamilies")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toMatch(/Organizer/);
  });
});
