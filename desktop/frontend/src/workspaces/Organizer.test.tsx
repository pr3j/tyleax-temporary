import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup, within } from "@testing-library/react";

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

// Curate (a tab of the Organizer) draws previews with the real font bytes; here a font "loads" as face-<id>.
vi.mock("../core/useFontFace", () => ({
  useFontFace: (fontId: string | null) => ({ fontFamily: fontId ? `face-${fontId}` : null, loading: false }),
}));

import { Organizer } from "./Organizer";
import { SettingsProvider } from "../core/useSettings";
import { CoreCallError } from "../core/client";

// The real class is mocked above; this is just its (message, reason?, suggestion?) shape.
const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const move = (i: number) => ({ fontId: `f${i}`, from: `/lib/Font${i}.ttf`, to: `/lib/Latin/sans/400/ttf/Font${i}.ttf`, alreadyOrganized: false });
const PLAN = {
  libraryId: "lib-a", mode: "full", root: "/music/Fonts", totalFonts: 2, planId: "plan-abc",
  proposedMoves: [move(1), move(2)], duplicateMoves: [], duplicateTarget: null,
  reviewFolder: null, conflictMoves: [], unreadableMoves: [], sidecarMoves: [], systemFileMoves: [], otherFileMoves: [],
  unplaced: [], notIndexed: 0, licensesLeftInPlace: [], warnings: [],
  layout: [{ path: "Latin/Sans Serif/Roboto", fonts: 3 }, { path: "Latin/Serif/Lora", fonts: 1 }, { path: "Persian/Sans Serif/Vazirmatn", fonts: 2 }],
  summary: { families: 3, alphabetFolders: [] },
  licenseMoves: [], conversions: [], emptyDirs: [],
  options: { structure: { language: true, category: true, alphabet: "auto", family: true, weight: false, format: false }, reviewFolder: "",
    duplicates: { enabled: true, includeMetadata: false }, unreadable: true,
    licenses: true, conversion: { enabled: false, formats: ["woff2"] }, cleanupEmptyDirs: true },
};
const RESULT = { moved: 2, skipped: [], duplicatesMoved: [], licensesMoved: [], conversions: [], conversionsFailed: [], emptyDirsRemoved: [], cancelled: false, totalSteps: 2, completedSteps: 2 };

function base(extra?: (m: string, p: any) => any) {
  return (method: string, params: any) => {
    const r = extra?.(method, params); if (r !== undefined) return r;
    switch (method) {
      case "library.list": return { libraries: [{ id: "lib-a", name: "Alpha", rootPath: "/music/Fonts" }] };
      case "organizer.analyze": return { totalFamilies: 2, totalFiles: 2, variableFonts: 0, staticFonts: 2, fontsWithIncompleteMetadata: 0, largestFamilies: [], averageFamilySize: 1 };
      case "duplicate.find": return { exactDuplicates: [], metadataDuplicates: [] };
      case "organizer.planFull": return PLAN;
      case "jobs.start": return { id: "job-1" };
      case "jobs.list": return { jobs: [] };
      default: return {};
    }
  };
}
const emit = async (name: string, payload: any) => { await act(async () => { (handlers[name] ?? []).forEach((cb) => cb(payload)); }); };
const named = (m: string) => calls.filter((c) => c.method === m);

/** Clicks "Preview plan" and lets the one-time analysis job finish, as the core would. */
async function clickPreview() {
  const btn = await screen.findByText("Preview plan");
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
  await act(async () => { fireEvent.click(btn); });
  await waitFor(() => expect(named("jobs.start").some((c) => c.params.jobType === "organizer.prepare")).toBe(true));
  await emit("job.completed", { id: "job-1", jobType: "organizer.prepare", result: { fonts: 2, families: 2 } });
}

async function previewPlan() {
  render(<SettingsProvider><Organizer /></SettingsProvider>);
  await clickPreview();
  await screen.findByText("Apply plan");
}

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  responder = base();
});

describe("Organizer", () => {
  it("applies the plan as a background JOB, never as a blocking request", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Apply plan")); });
    await waitFor(() => expect(named("jobs.start").some((c) => c.params.jobType === "organizer.apply")).toBe(true));
    expect(named("jobs.start").find((c) => c.params.jobType === "organizer.apply")!.params).toEqual({ jobType: "organizer.apply", params: { planId: "plan-abc", confirm: true } });
    expect(named("organizer.apply").length).toBe(0);
  });

  it("shows live progress, then keeps the result banner after the rescan", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Apply plan")); });
    await screen.findByText("Applying plan…");
    await emit("job.progress", { id: "job-1", jobType: "organizer.apply", progress: 1, total: 2, message: "Moved Font1.ttf" });
    expect(screen.getByText("Moved Font1.ttf")).toBeTruthy();
    expect(screen.getByText(/1 of 2/)).toBeTruthy();
    const analyzeBefore = named("organizer.analyze").length;
    await emit("job.completed", { id: "job-1", jobType: "organizer.apply", result: RESULT });
    await waitFor(() => expect(named("organizer.analyze").length).toBeGreaterThan(analyzeBefore)); // it did rescan…
    await settle();
    expect(screen.getByText(/Done - 2 structure moves/)).toBeTruthy();                              // …and the summary survived it
    expect(screen.queryByText("Applying plan…")).toBeNull();
  });

  it("Cancel stops the job and reports how far it got", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Apply plan")); });
    await screen.findByText("Applying plan…");
    await act(async () => { fireEvent.click(screen.getByText("Cancel")); });
    expect(named("jobs.cancel")[0].params).toEqual({ id: "job-1" });
    await emit("job.cancelled", { id: "job-1", jobType: "organizer.apply",
      result: { ...RESULT, moved: 1, cancelled: true, completedSteps: 1, totalSteps: 2 } });
    await settle();
    expect(screen.getByText(/Stopped after 1 of 2 steps/)).toBeTruthy();
  });

  it("a failed job shows the failure and that nothing is lost", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Apply plan")); });
    await screen.findByText("Applying plan…");
    await emit("job.failed", { id: "job-1", jobType: "organizer.apply", message: "disk full" });
    await waitFor(() => expect(screen.getByText(/Applying the plan failed: disk full/)).toBeTruthy());
    expect(screen.queryByText("Applying plan…")).toBeNull();
  });

  it("picks the running job back up when you return to the workspace", async () => {
    responder = base((m) => m === "jobs.list" ? { jobs: [{ id: "job-9", jobType: "organizer.apply", status: "running", progress: 40, total: 100, message: "Moved Font40.ttf", result: null }] } : undefined);
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Applying plan…");
    expect(screen.getByText("Moved Font40.ttf")).toBeTruthy();
    expect(screen.getByText(/40 of 100/)).toBeTruthy();
  });

  it("changing an option discards the previewed plan instead of applying a stale one", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Tidy up empty folders afterwards").closest("button")!); });
    expect(screen.queryByText("Apply plan")).toBeNull();
    expect(screen.getByText("Preview plan")).toBeTruthy();
  });

  it("shows the specific reason for a failure, not just the generic headline", async () => {
    responder = base((m) => { if (m === "organizer.planFull") throw new Err("\"organizer.planFull\" received invalid parameters.", "Pick a folder for duplicates.", "Check the options."); return undefined; });
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await clickPreview();
    await waitFor(() => expect(screen.getByText(/Pick a folder for duplicates\./)).toBeTruthy());
  });

  it("shows something when a non-core error happens (it used to be swallowed)", async () => {
    responder = base((m) => { if (m === "organizer.planFull") throw new TypeError("network down"); return undefined; });
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await clickPreview();
    await waitFor(() => expect(screen.getByText(/network down/)).toBeTruthy());
  });
});

describe("Organizer - layout, review folder and analysis", () => {
  it("shows an example path that follows the layout options", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const example = await screen.findByTestId("example-path");
    expect(example.textContent).toBe("Latin / Sans Serif / Roboto / Roboto-Bold.ttf");
    await act(async () => { fireEvent.click(screen.getByText("Weight folders").closest("button")!); });
    await act(async () => { fireEvent.click(screen.getByText("Format folders").closest("button")!); });
    expect(screen.getByTestId("example-path").textContent).toBe("Latin / Sans Serif / Roboto / 700 Bold / TTF / Roboto-Bold.ttf");
    await act(async () => { fireEvent.click(screen.getByText("Family folder").closest("button")!); });
    expect(screen.getByTestId("example-path").textContent).toBe("Latin / Sans Serif / 700 Bold / TTF / Roboto-Bold.ttf");
  });

  it("offers an A-Z index choice only while Family folders are on", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const select = (await screen.findByLabelText("A-Z index")) as HTMLSelectElement;
    expect(select.value).toBe("auto");
    await act(async () => { fireEvent.change(select, { target: { value: "always" } }); });
    expect(screen.getByTestId("example-path").textContent).toBe("Latin / Sans Serif / R / Roboto / Roboto-Bold.ttf");
    await act(async () => { fireEvent.click(screen.getByText("Family folder").closest("button")!); });
    expect(screen.queryByLabelText("A-Z index")).toBeNull();
  });

  it("suggests a review folder outside the library and sends what you typed", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const input = (await screen.findByLabelText("Review folder")) as HTMLInputElement;
    await waitFor(() => expect(input.placeholder).toBe("/music/Alpha - Review"));
    await act(async () => { fireEvent.change(input, { target: { value: "  /music/Fonts to check  " } }); });
    await clickPreview();
    await waitFor(() => expect(named("organizer.planFull").length).toBe(1));
    const sent = named("organizer.planFull")[0].params.options;
    expect(sent.reviewFolder).toBe("/music/Fonts to check");
    expect(sent.structure).toEqual({ language: true, category: true, alphabet: "auto", family: true, weight: false, format: false });
    expect(sent.duplicates).toEqual({ enabled: true, includeMetadata: false });
    expect(sent.unreadable).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("moveTo");
  });

  it("analyses the library as a job BEFORE planning, with progress, and plans only after it finishes", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const btn = await screen.findByText("Preview plan");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(btn); });
    await screen.findByText("Analysing your fonts…");
    expect(named("organizer.planFull").length).toBe(0); // not yet
    expect(named("jobs.start")[0].params).toEqual({ jobType: "organizer.prepare", params: { libraryId: "lib-a" } });
    await emit("job.progress", { id: "job-1", jobType: "organizer.prepare", progress: 40, total: 120, message: "Classifying families (40 of 120)" });
    expect(screen.getByText(/40 of 120 families/)).toBeTruthy();
    await emit("job.completed", { id: "job-1", jobType: "organizer.prepare", result: {} });
    await screen.findByText("Apply plan");
    expect(named("organizer.planFull").length).toBe(1);
    expect(screen.queryByText("Analysing your fonts…")).toBeNull();
  });

  it("cancelling the analysis stops quietly - no plan and no error", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const btn = await screen.findByText("Preview plan");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(btn); });
    await screen.findByText("Analysing your fonts…");
    await act(async () => { fireEvent.click(screen.getByText("Cancel")); });
    expect(named("jobs.cancel")[0].params).toEqual({ id: "job-1" });
    await emit("job.cancelled", { id: "job-1", jobType: "organizer.prepare" });
    await waitFor(() => expect(screen.queryByText("Analysing your fonts…")).toBeNull());
    expect(named("organizer.planFull").length).toBe(0);
    expect(screen.queryByText(/failed/i)).toBeNull();
    expect(screen.getByText("Preview plan")).toBeTruthy();
  });

  it("shows a failed analysis instead of hanging", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const btn = await screen.findByText("Preview plan");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(btn); });
    await emit("job.failed", { id: "job-1", jobType: "organizer.prepare", message: "disk error" });
    await waitFor(() => expect(screen.getByText(/Analysing the library failed: disk error/)).toBeTruthy());
    expect(named("organizer.planFull").length).toBe(0);
  });

  it("handles the analysis finishing before the start request even returns", async () => {
    responder = base((m) => {
      if (m === "jobs.start") {
        // the completion event arrives while the reply is still in flight
        queueMicrotask(() => (handlers["job.completed"] ?? []).forEach((cb) => cb({ id: "job-1", jobType: "organizer.prepare", result: {} })));
        return { id: "job-1" };
      }
      return undefined;
    });
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const btn = await screen.findByText("Preview plan");
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(btn); });
    await screen.findByText("Apply plan");
  });

  it("previews the final folder tree with font counts", async () => {
    await previewPlan();
    const tree = screen.getByTestId("structure-preview");
    expect(tree.textContent).toContain("Fonts");
    expect(tree.textContent).toContain("6 fonts");
    expect(tree.textContent).toContain("Latin");
    expect(tree.textContent).toContain("Persian");
    expect(tree.textContent).toContain("Sans Serif");
    expect(tree.textContent).not.toContain("Roboto"); // families are one level deeper: closed until clicked
    await act(async () => { fireEvent.click(within(tree).getAllByText("Sans Serif")[0].closest("button")!); });
    expect(tree.textContent).toContain("Roboto");
  });

  it("tells you a review folder is needed, and where set-aside files will go", async () => {
    responder = base((m) => m === "organizer.planFull" ? { ...PLAN, warnings: [{ code: "reviewFolderNeeded", message: "Choose a review folder to let duplicates be moved aside (nothing is ever deleted)." }] } : undefined);
    await previewPlan();
    expect(screen.getByText(/Choose a review folder to let duplicates be moved aside/)).toBeTruthy();

    cleanup(); calls.length = 0;
    responder = base((m) => m === "organizer.planFull" ? { ...PLAN, reviewFolder: "/music/Fonts to check",
      duplicateMoves: [{ fontId: "d1", from: "/lib/a.ttf", to: "/music/Fonts to check/Duplicates/duplicate-001/a.ttf", kind: "identical_file", hash: "abc" }],
      unreadableMoves: [{ fontId: null, from: "/lib/bad.ttf", to: "/music/Fonts to check/Unreadable/bad.ttf", kind: "unreadable" }] } : undefined);
    await previewPlan();
    expect(screen.getByText(/2 file\(s\) will be moved to/)).toBeTruthy();
    expect(screen.getAllByText("/music/Fonts to check").length).toBeGreaterThan(0);
    expect(screen.getByText(/nothing is deleted/)).toBeTruthy();
  });

  it("explains a license left beside several families and fonts that aren't scanned yet", async () => {
    responder = base((m) => m === "organizer.planFull" ? { ...PLAN, notIndexed: 3, licensesLeftInPlace: ["/lib/OFL.txt"] } : undefined);
    await previewPlan();
    expect(screen.getByText(/3 font files are in this folder but not scanned yet/)).toBeTruthy();
    expect(screen.getByText(/can’t be known whose they are/)).toBeTruthy();
  });

  it("the result banner points to the review folder and its manifest", async () => {
    await previewPlan();
    await act(async () => { fireEvent.click(screen.getByText("Apply plan")); });
    await screen.findByText("Applying plan…");
    await emit("job.completed", { id: "job-1", jobType: "organizer.apply", result: { ...RESULT, reviewFolder: "/music/Fonts to check",
      duplicatesMoved: [{ fontId: "d", from: "/a", to: "/b", kind: "identical_file", hash: "h" }],
      conflictsMoved: [{ fontId: "c", from: "/c", to: "/d", kind: "name_conflict" }], unreadableMoved: [] } });
    await waitFor(() => expect(screen.getByText(/open REVIEW_MANIFEST\.csv there/)).toBeTruthy());
    expect(screen.getByText(/Done - 2 structure moves, 1 duplicate, 1 other file set aside, 0 licenses, 0 conversions, 0 empty folders removed\./)).toBeTruthy();
    expect(screen.getByText(/Nothing was deleted/)).toBeTruthy();
  });

  it("offers the library in the Font Manager and a one-click suggested review folder", async () => {
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Preview plan");
    expect(screen.getByTitle("Show this library's fonts in the Font Manager")).toBeTruthy();
    const input = (await screen.findByLabelText("Review folder")) as HTMLInputElement;
    expect(input.value).toBe("");
    await act(async () => { fireEvent.click(screen.getByText("Use suggested folder")); });
    expect((screen.getByLabelText("Review folder") as HTMLInputElement).value).toBe("/music/Alpha - Review");
  });

  it("refuses to preview an unscanned library instead of showing an empty plan", async () => {
    responder = base((m) => {
      if (m === "organizer.analyze") return { totalFamilies: 0, totalFiles: 0, variableFonts: 0, staticFonts: 0, fontsWithIncompleteMetadata: 0, largestFamilies: [], averageFamilySize: 0 };
      return undefined;
    });
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    const scanButton = await screen.findByRole("button", { name: "Scan" });
    await act(async () => { fireEvent.click(scanButton); });
    await waitFor(() => expect(named("organizer.analyze").length).toBe(1));
    const previewButton = await screen.findByText("Preview plan");
    await act(async () => { fireEvent.click(previewButton); });
    await waitFor(() => expect(screen.getByText(/no scanned fonts yet/)).toBeTruthy());
    expect(named("jobs.start").filter((c) => c.params.jobType === "organizer.prepare").length).toBe(0);
    expect(named("organizer.planFull").length).toBe(0);
  });

  it("picks up a library created on the Dashboard after it mounted", async () => {
    let registered: { id: string; name: string; rootPath: string }[] = [];
    responder = base((m) => (m === "library.list" ? { libraries: registered } : undefined));
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText(/Register a library on the Dashboard first/);
    registered = [{ id: "lib-new", name: "Fresh", rootPath: "/fonts/fresh" }];
    await emit("library.created", { id: "lib-new", name: "Fresh" });
    await screen.findByText("Preview plan");
    expect(screen.queryByText(/Register a library on the Dashboard first/)).toBeNull();
  });

  it("the Dashboard Organize button focuses that library here", async () => {
    responder = base((m) =>
      m === "library.list"
        ? { libraries: [{ id: "lib-a", name: "Alpha", rootPath: "/music/Fonts" }, { id: "lib-b", name: "Beta", rootPath: "/fonts/b" }] }
        : undefined,
    );
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Preview plan");
    const select = screen.getByLabelText("Library") as HTMLSelectElement;
    expect(select.value).toBe("lib-a");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("tyleax:focus-library-organizer", { detail: { libraryId: "lib-b" } }));
    });
    await waitFor(() => expect((screen.getByLabelText("Library") as HTMLSelectElement).value).toBe("lib-b"));
  });

  it("reloads the libraries when you come back to this workspace", async () => {
    const { rerender } = render(<SettingsProvider><Organizer active={false} /></SettingsProvider>);
    await screen.findByText("Preview plan");
    const before = named("library.list").length;
    rerender(<SettingsProvider><Organizer active /></SettingsProvider>);
    await waitFor(() => expect(named("library.list").length).toBeGreaterThan(before));
  });
});

/** The core's answers for the Curate tab, layered over the Organizer's own. */
function withCuration(extra?: (m: string, p: any) => any) {
  return base((m, p) => {
    const r = extra?.(m, p); if (r !== undefined) return r;
    switch (m) {
      case "curation.getTaxonomy": return { categories: [{ key: "1", name: "Sans Serif - Modern", folder: "01_Sans_Modern", color: "#00ff88", suggest: { engine: ["sans"], languages: [] } }],
        tiers: [{ key: "1", name: "Favorite", folder: "A_Favorite" }], uncertainFolder: "REVIEW_LATER" };
      case "curation.list": return { items: [{ id: "a1", name: "Alpha", fontCount: 1, status: "undecided", categoryKey: null, tierKey: null }], counts: { total: 1, decided: 0, uncertain: 0, undecided: 1 } };
      case "curation.family": return { id: "a1", name: "Alpha", fonts: [{ id: "a-400", styleName: "Regular", weight: 400, isItalic: false, fileName: "a.ttf", format: "ttf", filePath: "/lib/a.ttf" }],
        engine: { category: "sans", language: "latin", categoryName: "Sans Serif" }, suggestedCategoryKey: "1", decision: null };
      case "curation.summary": return { counts: { total: 1, decided: 0, uncertain: 0, undecided: 1 }, perCategory: {}, perTier: {} };
      case "curation.set": return { familyId: p.familyId, previous: null };
    }
    return undefined;
  });
}
const curationCalls = () => calls.filter((c) => c.method.startsWith("curation."));
const modeSelect = () => screen.getByLabelText("Families I haven't decided") as HTMLSelectElement;
async function openCurateTab() {
  await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Curate by hand" })); });
  await screen.findByTestId("family-name");
}

describe("Organizer - Manual or Automatic (Curate by hand)", () => {
  it("opens on Organize and asks the core nothing about curation until the Curate tab is opened", async () => {
    responder = withCuration();
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Preview plan");
    expect(screen.getByRole("tab", { name: "Organize" }).getAttribute("aria-selected")).toBe("true");
    expect(curationCalls().length).toBe(0);
    await openCurateTab();
    expect(screen.getByRole("tab", { name: "Curate by hand" }).getAttribute("aria-selected")).toBe("true");
    expect(named("curation.getTaxonomy").length).toBe(1);
    expect(named("curation.list")[0].params.libraryId).toBe("lib-a");
  });

  it("sends the mode with the plan request: automatic (hybrid) by default", async () => {
    responder = withCuration();
    await previewPlan();
    expect(modeSelect().value).toBe("automatic");
    expect(named("organizer.planFull")[0].params.options.mode).toBe("automatic");
  });

  it("'Leave them where they are' sends mode manual", async () => {
    responder = withCuration();
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Preview plan");
    await act(async () => { fireEvent.change(modeSelect(), { target: { value: "manual" } }); });
    await clickPreview();
    await screen.findByText("Apply plan");
    expect(named("organizer.planFull")[0].params.options.mode).toBe("manual");
  });

  it("changing the mode discards a previewed plan, so a stale one can never be applied", async () => {
    responder = withCuration();
    await previewPlan();
    await act(async () => { fireEvent.change(modeSelect(), { target: { value: "manual" } }); });
    expect(screen.queryByText("Apply plan")).toBeNull();
    expect(screen.getByText("Preview plan")).toBeTruthy();
  });

  it("the plan review says how many families your decisions placed and what happens to the rest", async () => {
    responder = withCuration((m) => m === "organizer.planFull"
      ? { ...PLAN, organizeMode: "manual", curation: { byHand: 12, decided: 10, uncertain: 2, undecided: 30, leftInPlace: 30 } } : undefined);
    await previewPlan();
    expect(screen.getByTestId("plan-curation").textContent).toBe("12 families placed by your decisions, 30 left in place.");

    cleanup(); calls.length = 0;
    responder = withCuration((m) => m === "organizer.planFull"
      ? { ...PLAN, organizeMode: "automatic", curation: { byHand: 1, decided: 1, uncertain: 0, undecided: 40, leftInPlace: 0 } } : undefined);
    await previewPlan();
    expect(screen.getByTestId("plan-curation").textContent).toBe("1 family placed by your decisions, 40 organized automatically.");
  });

  it("says nothing about decisions when there are none and the engine does everything", async () => {
    responder = withCuration((m) => m === "organizer.planFull"
      ? { ...PLAN, organizeMode: "automatic", curation: { byHand: 0, decided: 0, uncertain: 0, undecided: 5, leftInPlace: 0 } } : undefined);
    await previewPlan();
    expect(screen.queryByTestId("plan-curation")).toBeNull();
  });

  it("'Review & apply my decisions' returns to Organize in pure-manual mode and drops any old plan", async () => {
    responder = withCuration();
    await previewPlan();                                            // an old plan is on screen
    await openCurateTab();
    await act(async () => { fireEvent.click(screen.getAllByText(/Review & apply my decisions/)[0]); });
    expect(screen.getByRole("tab", { name: "Organize" }).getAttribute("aria-selected")).toBe("true");
    expect(modeSelect().value).toBe("manual");
    expect(screen.queryByText("Apply plan")).toBeNull();            // it has to be previewed again with the new mode
    await clickPreview();
    await screen.findByText("Apply plan");
    expect(named("organizer.planFull").at(-1)!.params.options.mode).toBe("manual");
  });

  it("Curate's shortcuts go quiet when you leave the Organizer for ANOTHER workspace (the app keeps every workspace mounted)", async () => {
    responder = withCuration();
    const { rerender } = render(<SettingsProvider><Organizer active /></SettingsProvider>);
    await screen.findByText("Preview plan");
    await openCurateTab();
    rerender(<SettingsProvider><Organizer active={false} /></SettingsProvider>);                          // the person switched to the Font Manager
    for (const key of ["/", "Enter", "1", " "]) await act(async () => { fireEvent.keyDown(window, { key }); });
    expect(named("curation.set").length).toBe(0);                    // nothing was filed from the other workspace
    rerender(<SettingsProvider><Organizer active /></SettingsProvider>);                                  // and back again
    await act(async () => { fireEvent.keyDown(window, { key: "/" }); });
    await waitFor(() => expect(named("curation.set").length).toBe(1));
  });

  it("Curate's keyboard shortcuts go quiet when you are on the Organize tab, and wake up when you come back", async () => {
    responder = withCuration();
    render(<SettingsProvider><Organizer /></SettingsProvider>);
    await screen.findByText("Preview plan");
    await openCurateTab();
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Organize" })); });
    await act(async () => { fireEvent.keyDown(window, { key: "/" }); });
    expect(named("curation.set").length).toBe(0);                  // the family was NOT marked "not sure" from the other tab
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: "Curate by hand" })); });
    await act(async () => { fireEvent.keyDown(window, { key: "/" }); });
    await waitFor(() => expect(named("curation.set").length).toBe(1));
    expect(named("curation.set")[0].params).toEqual({ familyId: "a1", decision: { status: "uncertain" } });
  });
});

async function settle(ms = 300) { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); }
