import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, cleanup, waitFor } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
let responder: (method: string, params: any) => any;
vi.mock("../../core/client", () => {
  class CoreCallError extends Error {
    reason?: string; suggestion?: string;
    constructor(message: string, reason?: string, suggestion?: string) { super(message); this.reason = reason; this.suggestion = suggestion; }
  }
  return { CoreCallError, callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }), onCoreEvent: vi.fn(async () => () => undefined) };
});
vi.mock("../../core/useFontFace", () => ({ useFontFace: (id: string | null) => ({ fontFamily: id ? `face-${id}` : null, loading: false, failed: false }) }));
vi.mock("../../core/useSettings", () => ({ useSettings: () => ({ settings: {}, set: vi.fn(async () => undefined), setDebounced: vi.fn(), loaded: true, fromCore: true }), getSetting: (s: any, k: string, f: string) => s[k] ?? f }));

const ctx = {
  baskets: [] as any[], activeBasketId: "b1", activeBasket: null as any, setActiveBasketId: vi.fn(), createBasket: vi.fn(), renameBasket: vi.fn(), deleteBasket: vi.fn(),
  deleteAllBaskets: vi.fn(), addFonts: vi.fn(), removeFont: vi.fn(), clearBasket: vi.fn(), updateFontActivation: vi.fn(),
};
vi.mock("../../core/BasketContext", () => ({ useBaskets: () => ctx }));

(globalThis as any).IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };

import { BasketPanel } from "./BasketPanel";
import { CoreCallError } from "../../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;
const font = (over: any = {}) => ({ fontId: "f1", fileName: "Roboto.ttf", styleName: null, weight: 400, isItalic: false, isVariable: false, format: "ttf", activatedAt: null, addedAt: "", ...over });
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const named = (m: string) => calls.filter((c) => c.method === m);

beforeEach(() => {
  cleanup(); calls.length = 0;
  for (const v of Object.values(ctx)) if (typeof v === "function") (v as any).mockReset?.();
  const basket = { id: "b1", name: "Poster fonts", createdAt: "", fonts: [font()] };
  ctx.baskets = [basket]; ctx.activeBasket = basket;
  responder = (m) => {
    if (m === "font.get") return { font: { activatedAt: null } };
    if (m === "font.activate") return { font: { activatedAt: "2026-01-01T00:00:00Z" } };
    if (m === "font.deactivate") return { font: { activatedAt: null } };
    if (m === "project.list") return { projects: [{ id: "p1", name: "Rebrand" }] };
    return {};
  };
});

describe("BasketPanel - what a font's buttons do", () => {
  it("activating asks the core, and tells the basket the new state", async () => {
    render(<BasketPanel />);
    await click(await screen.findByTitle("Activate"));
    await waitFor(() => expect(named("font.activate")[0].params).toEqual({ id: "f1" }));
    await waitFor(() => expect(ctx.updateFontActivation).toHaveBeenCalledWith("f1", "2026-01-01T00:00:00Z"));
  });

  it("deactivating an active font asks the core to deactivate", async () => {
    ctx.activeBasket.fonts = [font({ activatedAt: "2026-01-01T00:00:00Z" })];
    render(<BasketPanel />);
    await click(await screen.findByTitle("Deactivate"));
    await waitFor(() => expect(named("font.deactivate")[0].params).toEqual({ id: "f1" }));
  });

  it("if a font cannot be activated, you are told why (the button used to do nothing, silently)", async () => {
    responder = (m) => { if (m === "font.activate") throw new Err("Core call failed.", "The font file has been moved."); return m === "font.get" ? { font: { activatedAt: null } } : {}; };
    render(<BasketPanel />);
    await click(await screen.findByTitle("Activate"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn't activate Roboto\.ttf/);
    expect(alert.textContent).toMatch(/The font file has been moved/);
    expect(ctx.updateFontActivation).not.toHaveBeenCalledWith("f1", expect.stringContaining("2026"));
  });

  it("sending to a project adds the font, and says so", async () => {
    render(<BasketPanel />);
    await click(await screen.findByTitle("Send to project"));
    await click(await screen.findByRole("button", { name: "Rebrand" }));
    await waitFor(() => expect(named("project.addFont")[0].params).toEqual({ projectId: "p1", fontId: "f1" }));
    await screen.findByText(/Added to “Rebrand”/);
  });

  it("if sending fails the menu does NOT close as if it worked, and the reason is shown", async () => {
    responder = (m) => { if (m === "project.addFont") throw new Err("Core call failed.", "That font is already in the project."); if (m === "project.list") return { projects: [{ id: "p1", name: "Rebrand" }] }; return m === "font.get" ? { font: { activatedAt: null } } : {}; };
    render(<BasketPanel />);
    await click(await screen.findByTitle("Send to project"));
    await click(await screen.findByRole("button", { name: "Rebrand" }));
    await screen.findByText(/That font is already in the project/);
    expect(screen.queryByText(/Added to/)).toBeNull();
    expect(screen.getByRole("button", { name: "Rebrand" })).toBeTruthy();            // menu still open, so it can be retried
  });

  it("a project list that cannot be loaded says so instead of 'No projects yet'", async () => {
    responder = (m) => { if (m === "project.list") throw new Err("Core call failed.", "The database is locked."); return m === "font.get" ? { font: { activatedAt: null } } : {}; };
    render(<BasketPanel />);
    await click(await screen.findByTitle("Send to project"));
    await screen.findByText(/The database is locked/);
    expect(screen.queryByText("No projects yet")).toBeNull();
  });

  it("with no projects it says so; and 'show in file explorer' reports a failure", async () => {
    responder = (m) => { if (m === "project.list") return { projects: [] }; if (m === "font.revealInExplorer") throw new Error("explorer is not available"); return m === "font.get" ? { font: { activatedAt: null } } : {}; };
    render(<BasketPanel />);
    await click(await screen.findByTitle("Send to project"));
    await screen.findByText("No projects yet");
    await click(screen.getByTitle("Show in File Explorer"));
    await screen.findByText(/explorer is not available/);
  });

  it("removing a font tells the basket which one", async () => {
    render(<BasketPanel />);
    await click(await screen.findByTitle("Remove from basket"));
    expect(ctx.removeFont).toHaveBeenCalledWith("f1");
  });
});
