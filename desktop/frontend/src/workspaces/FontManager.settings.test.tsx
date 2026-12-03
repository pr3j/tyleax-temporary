import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup } from "@testing-library/react";

/**
 * FontManager's preview/auto-scroll preferences, against the REAL settings hook (the main FontManager test file stubs
 * it out). Only the core is faked.
 */
const calls: { method: string; params: any }[] = [];
let saved: Record<string, string> = {};

vi.mock("../core/client", () => {
  class CoreCallError extends Error {}
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "settings.getAll": return saved;
        case "library.list": return { libraries: [] };
        case "classification.listTags": return { tags: [] };
        case "search.run": return { results: [], total: 0 };
        case "search.distributions": return { axes: {} };
        default: return {};
      }
    }),
    onCoreEvent: vi.fn(async () => () => {}),
  };
});
vi.mock("../core/useFontFace", () => ({ useFontFace: () => ({ fontFamily: null, loading: false }) }));
vi.mock("../core/useJobs", () => ({ useJobs: () => ({ startJob: vi.fn(async () => undefined) }) }));
vi.mock("../core/SelectionContext", () => ({ useSelection: () => ({ selected: null, select: vi.fn() }) }));
vi.mock("../core/BasketContext", () => ({ useBaskets: () => ({ updateFontActivation: vi.fn() }) }));
vi.mock("../components/fonts/ChartSearch", () => ({ ChartSearch: () => null }));

import { FontManager } from "./FontManager";
import { SettingsProvider } from "../core/useSettings";

const mount = () => render(<SettingsProvider><FontManager /></SettingsProvider>);

beforeEach(() => {
  cleanup(); calls.length = 0; saved = {};
  (globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
});

const writes = (key: string) => calls.filter((c) => c.method === "settings.set" && c.params.key === key);
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const openPreviewSettings = async () => { await act(async () => { fireEvent.click(screen.getByTitle("Preview settings")); }); };

describe("FontManager - saved preferences", () => {
  it("restores the auto-scroll speed you chose last time (it used to start from the default every launch)", async () => {
    saved = { "ui.manager.autoScrollSpeed": "250" };
    mount();
    await openPreviewSettings();
    await waitFor(() => expect(screen.getByText("Auto-scroll: 250ms")).toBeTruthy());
  });

  it("typing a preview text saves once, after you stop - the preview itself follows every keystroke", async () => {
    mount();
    await openPreviewSettings();
    const box = (await screen.findByPlaceholderText("Aa Bb Gg")) as HTMLInputElement;
    for (const text of ["H", "He", "Hel", "Hell", "Hello"]) await act(async () => { fireEvent.change(box, { target: { value: text } }); });
    expect(box.value).toBe("Hello");
    expect(writes("ui.manager.previewText")).toHaveLength(0);
    await sleep(600);
    expect(writes("ui.manager.previewText").map((w) => w.params.value)).toEqual(["Hello"]);
  });

  it("dragging the auto-scroll slider moves it at once and saves only where it stops", async () => {
    saved = { "ui.manager.autoScrollSpeed": "250" };
    mount();
    await openPreviewSettings();
    const slider = (await screen.findByText(/Auto-scroll: \d+ms/)).parentElement!.querySelector("input[type=range]") as HTMLInputElement;
    for (const v of ["300", "400", "500", "600"]) await act(async () => { fireEvent.change(slider, { target: { value: v } }); });
    expect(screen.getByText("Auto-scroll: 600ms")).toBeTruthy();
    await sleep(600);
    expect(writes("ui.manager.autoScrollSpeed").map((w) => w.params.value)).toEqual(["600"]);
  });

  it("the choice made by a single click (sort order) is still saved straight away", async () => {
    mount();
    const sort = (await screen.findByDisplayValue("Name")) as HTMLSelectElement;
    await act(async () => { fireEvent.change(sort, { target: { value: sort.options[1].value } }); });
    expect(writes("ui.manager.sortBy")).toHaveLength(1);                               // no waiting
  });
});
