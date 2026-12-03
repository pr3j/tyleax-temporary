import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";

/** BasketPanel's preview controls against the REAL settings store (BasketPanel.test.tsx stubs it). Only the core is faked. */
const calls: { method: string; params: any }[] = [];
let saved: Record<string, string> = {};
vi.mock("../../core/client", () => {
  class CoreCallError extends Error {}
  return {
    CoreCallError,
    callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return method === "settings.getAll" ? saved : {}; }),
    onCoreEvent: vi.fn(async () => () => undefined),
  };
});
vi.mock("../../core/useFontFace", () => ({ useFontFace: () => ({ fontFamily: null, loading: false, failed: false }) }));
const basket = { id: "b1", name: "Poster fonts", createdAt: "", fonts: [] as any[] };
const ctx = {
  baskets: [basket], activeBasketId: "b1", activeBasket: basket, setActiveBasketId: vi.fn(), createBasket: vi.fn(), renameBasket: vi.fn(), deleteBasket: vi.fn(),
  deleteAllBaskets: vi.fn(), addFonts: vi.fn(), removeFont: vi.fn(), clearBasket: vi.fn(), updateFontActivation: vi.fn(),
};
vi.mock("../../core/BasketContext", () => ({ useBaskets: () => ctx }));
(globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };

import { BasketPanel } from "./BasketPanel";
import { SettingsProvider } from "../../core/useSettings";

const writes = (key: string) => calls.filter((c) => c.method === "settings.set" && c.params.key === key);
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const mount = () => render(<SettingsProvider><BasketPanel /></SettingsProvider>);

beforeEach(() => { cleanup(); calls.length = 0; saved = {}; });

describe("BasketPanel - preview controls and saving", () => {
  it("typing the preview text follows every keystroke but saves once, when you pause", async () => {
    mount();
    const box = (await screen.findByTitle("Basket preview text")) as HTMLInputElement;
    for (const t of ["P", "Po", "Pos", "Post"]) await change(box, t);
    expect(box.value).toBe("Post");
    expect(writes("ui.basket.previewText")).toHaveLength(0);
    await sleep(600);
    expect(writes("ui.basket.previewText").map((w) => w.params.value)).toEqual(["Post"]);
  });

  it("dragging the size slider saves only where it stops", async () => {
    mount();
    const slider = (await screen.findByTitle("Default preview size")) as HTMLInputElement;
    for (const v of ["30", "40", "50", "60"]) await change(slider, v);
    await sleep(600);
    expect(writes("ui.basket.previewFontSize").map((w) => w.params.value)).toEqual(["60"]);
  });

  it("shows the preview text saved last time", async () => {
    saved = { "ui.basket.previewText": "Saved sample" };
    mount();
    await sleep(100);
    expect(((await screen.findByTitle("Basket preview text")) as HTMLInputElement).value).toBe("Saved sample");
  });

  it("leaving the screen right after typing does not lose the last words", async () => {
    const view = mount();
    await change(await screen.findByTitle("Basket preview text"), "Quick");
    view.unmount();
    await sleep(0);
    expect(writes("ui.basket.previewText").map((w) => w.params.value)).toEqual(["Quick"]);
  });
});
