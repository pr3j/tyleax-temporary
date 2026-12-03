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

import { BrandSystems } from "./BrandSystems";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const FONT_NAMES: Record<string, string> = { roboto: "Roboto.ttf", lato: "Lato.ttf" };
interface Sys { id: string; name: string; primaryFontId: string | null; secondaryFontId: string | null; accentFontId: string | null; colors: Record<string, string[]>; voice: Record<string, string> }
let systems: Sys[];
let nextId: number;
const sys = (id: string, name: string, over: Partial<Sys> = {}): Sys => ({ id, name, primaryFontId: null, secondaryFontId: null, accentFontId: null, colors: { primary: ["#112233"] }, voice: {}, ...over });

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    const find = (id: string) => systems.find((x) => x.id === id)!;
    switch (method) {
      case "project.list": return { projects: [] };
      case "brandsystem.list": return { brandSystems: systems.map((x) => ({ id: x.id, name: x.name })) };
      case "brandsystem.get": return { brandSystem: JSON.parse(JSON.stringify(find(p.id))) };
      case "brandsystem.create": { const x = sys(`b${nextId++}`, p.name); systems = [...systems, x]; return { brandSystem: { id: x.id, name: x.name } }; }
      case "brandsystem.update": { const { id, ...patch } = p; Object.assign(find(id), patch); return {}; }
      case "brandsystem.delete": systems = systems.filter((x) => x.id !== p.id); return {};
      case "brandsystem.exportTokens": return { css: ":root { --brand-primary: #112233; }" };
      case "font.get": if (FONT_NAMES[p.id]) return { font: { id: p.id, fileName: FONT_NAMES[p.id] } }; throw new Err("Core call failed.", `Font ${p.id} was not found.`);
      case "font.list": return { fonts: [{ id: "roboto", fileName: "Roboto.ttf" }, { id: "lato", fileName: "Lato.ttf" }] };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const voiceBox = (field: string) => screen.getByText(field).parentElement!.querySelector("textarea") as HTMLTextAreaElement;
const roleButton = (label: string) => screen.getByText(label).parentElement!.querySelector("button") as HTMLButtonElement;

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  systems = [sys("b1", "Acme", { primaryFontId: "roboto", secondaryFontId: "lato", colors: { primary: ["#112233", "#445566"], accent: ["#ff0000"] }, voice: { tone: "Warm" } }), sys("b2", "Globex")];
  nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

async function open(name = "Acme") {
  render(<BrandSystems />);
  await click(await screen.findByText(name));
  await screen.findByText("Typography");
}

describe("BrandSystems - basics", () => {
  it("opens a brand system: its colours, voice, and the NAME of each font role (it used to say 'Loading…' forever)", async () => {
    await open();
    expect((screen.getByLabelText("primary color 2") as HTMLInputElement).value).toBe("#445566");
    expect(voiceBox("tone").value).toBe("Warm");
    await waitFor(() => expect(roleButton("Primary").textContent).toBe("Roboto.ttf"));
    expect(roleButton("Secondary").textContent).toBe("Lato.ttf");
    expect(roleButton("Accent").textContent).toBe("Not set");
    expect(named("font.get")[0].params).toEqual({ id: "roboto" });
  });

  it("says so when a role's font is no longer in the library, instead of 'Loading…' for ever", async () => {
    systems[0].primaryFontId = "gone";
    await open();
    await waitFor(() => expect(roleButton("Primary").textContent).toMatch(/no longer in your library/i));
    expect(roleButton("Primary").textContent).not.toMatch(/Loading/);
  });

  it("choosing a font for a role saves it at once; 'Not set' clears it", async () => {
    await open();
    await click(roleButton("Accent"));
    await change(screen.getByPlaceholderText("Search fonts..."), "la");
    await click(await screen.findByText("Lato.ttf", { selector: "span" }));
    await waitFor(() => expect(named("brandsystem.update").at(-1)!.params).toEqual({ id: "b1", accentFontId: "lato" }));
    expect(roleButton("Accent").textContent).toBe("Lato.ttf");
    await click(roleButton("Primary"));
    await click(screen.getByText("Not set", { selector: "div button" }));
    await waitFor(() => expect(named("brandsystem.update").at(-1)!.params).toEqual({ id: "b1", primaryFontId: null }));
  });

  it("creates a brand system with the trimmed name and opens it; export shows the CSS", async () => {
    render(<BrandSystems />);
    await screen.findByText("Acme");
    await click(screen.getByLabelText("New brand system"));
    await change(screen.getByPlaceholderText("Brand name…"), "  Initech  ");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Brand name…").closest("form")!); });
    await waitFor(() => expect(named("brandsystem.create")[0].params).toEqual({ name: "Initech", projectId: undefined }));
    await screen.findByText("Typography");
    await click(screen.getByText("Export tokens"));
    await screen.findByText(/--brand-primary: #112233/);
  });
});

describe("BrandSystems - typing and colour pickers", () => {
  it("fast typing in a voice box keeps every character (it used to drop them while the save was in flight)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "brandsystem.update" ? gate.then(() => inner(m, p)) : inner(m, p));
    await open();
    const box = voiceBox("mission");
    for (const ch of ["a", "b", "c"]) await change(box, box.value + ch);       // each keystroke appends to what is on screen
    expect(box.value).toBe("abc");
    release();
    await sleep(700);
    expect(systems[0].voice.mission).toBe("abc");
  });

  it("the box is saved once after you pause, with the whole text - not once per keystroke", async () => {
    await open();
    const box = voiceBox("positioning");
    for (const ch of ["H", "Ha", "Hamburg"]) await change(box, ch);
    expect(named("brandsystem.update").length).toBe(0);                         // still waiting for the pause
    await sleep(700);
    expect(named("brandsystem.update").length).toBe(1);
    expect(named("brandsystem.update")[0].params).toEqual({ id: "b1", voice: { tone: "Warm", positioning: "Hamburg" } });
  });

  it("dragging a colour picker moves the swatch at once and saves once, with the final colour", async () => {
    await open();
    const picker = screen.getByLabelText("primary color 1") as HTMLInputElement;
    for (const hex of ["#200000", "#400000", "#800000"]) await change(picker, hex);
    expect(picker.value).toBe("#800000");
    expect(named("brandsystem.update").length).toBe(0);
    await sleep(700);
    expect(named("brandsystem.update").length).toBe(1);
    expect(named("brandsystem.update")[0].params.colors.primary).toEqual(["#800000", "#445566"]);
  });

  it("adds and removes a colour; the changes are saved together", async () => {
    await open();
    await click(screen.getAllByText("+ add")[3]);                               // neutral
    expect(screen.getByLabelText("neutral color 1")).toBeTruthy();
    await click(screen.getByLabelText("Remove primary color 1"));
    expect((screen.getByLabelText("primary color 1") as HTMLInputElement).value).toBe("#445566");
    await sleep(700);
    const last = named("brandsystem.update").at(-1)!.params.colors;
    expect(last.neutral).toEqual(["#888888"]);
    expect(last.primary).toEqual(["#445566"]);
    expect(last.accent).toEqual(["#ff0000"]);
  });

  it("'Export tokens' exports what is on screen: pending edits are saved first", async () => {
    await open();
    await change(screen.getByLabelText("primary color 1"), "#abcdef");
    await click(screen.getByText("Export tokens"));
    await screen.findByText(/--brand-primary/);
    const order = calls.map((c) => c.method).filter((m) => m === "brandsystem.update" || m === "brandsystem.exportTokens");
    expect(order).toEqual(["brandsystem.update", "brandsystem.exportTokens"]);
  });

  it("edits are saved the moment you leave the screen, and go to the brand system they were made in", async () => {
    await open();
    await change(voiceBox("tone"), "Bold");
    cleanup();
    expect(named("brandsystem.update").at(-1)!.params).toEqual({ id: "b1", voice: { tone: "Bold" } });
  });

  it("switching to another brand system straight after typing saves the first one's edit to the FIRST one", async () => {
    render(<BrandSystems />);
    await click(await screen.findByText("Acme"));
    await screen.findByText("Typography");
    await change(voiceBox("tone"), "Edited quickly");
    await click(screen.getByText("Globex"));
    // written straight away - before the next system is even read - not left waiting for the timer
    expect(named("brandsystem.update").length).toBe(1);
    expect(named("brandsystem.update")[0].params).toEqual({ id: "b1", voice: { tone: "Edited quickly" } });
    expect(calls.findIndex((c) => c.method === "brandsystem.update")).toBeLessThan(calls.findIndex((c) => c.method === "brandsystem.get" && c.params.id === "b2"));
    await waitFor(() => expect(systems[0].voice.tone).toBe("Edited quickly"));
    expect(systems[1].voice).toEqual({});
  });

  it("a save the core refuses is shown with the reason and the box goes back to what is really saved", async () => {
    await open();
    responder = backend((m) => { if (m === "brandsystem.update") throw new Err("Core call failed.", "Voice text is too long."); });
    await change(voiceBox("tone"), "x".repeat(10));
    await screen.findByText(/Voice text is too long/, undefined, { timeout: 2000 });
    await waitFor(() => expect(voiceBox("tone").value).toBe("Warm"));
  });
});

describe("BrandSystems - switching, deleting, failing", () => {
  it("switching quickly: a slow answer for the OLD system never shows under the new one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "brandsystem.get" && p.id === "b1" ? gate.then(() => inner(m, p)) : inner(m, p));
    render(<BrandSystems />);
    await click(await screen.findByText("Acme"));
    await click(screen.getByText("Globex"));
    await screen.findByRole("heading", { name: "Globex" });
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.getByRole("heading", { name: "Globex" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Acme" })).toBeNull();
  });

  it("a system that fails to open shows why, and the previous one is not left on screen", async () => {
    responder = backend((m, p) => { if (m === "brandsystem.get" && p.id === "b2") throw new Err("Core call failed.", "That brand system is damaged."); });
    await open();
    await click(screen.getByText("Globex"));
    await screen.findByText(/That brand system is damaged/);
    expect(screen.queryByRole("heading", { name: "Acme" })).toBeNull();
  });

  it("asks before deleting; 'no' does nothing; deleting the open one clears the screen; a failure is shown", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    await click(screen.getAllByTitle("Delete brand system")[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("brandsystem.delete").length).toBe(0);

    confirm.mockReturnValue(true);
    responder = backend((m) => { if (m === "brandsystem.delete") throw new Err("Core call failed.", "It is the default brand."); });
    await click(screen.getAllByTitle("Delete brand system")[0]);
    await screen.findByText(/It is the default brand/);
    expect(systems.length).toBe(2);

    responder = backend();
    await click(screen.getAllByTitle("Delete brand system")[0]);
    await screen.findByText(/Define typography roles/);
    expect(systems.map((x) => x.id)).toEqual(["b2"]);
  });

  it("a failed create is shown even though nothing is open; so is a failed list and a failed export", async () => {
    responder = backend((m) => { if (m === "brandsystem.create") throw new Err("Core call failed.", "The database is read-only."); });
    render(<BrandSystems />);
    await screen.findByText("Acme");
    await click(screen.getByLabelText("New brand system"));
    await change(screen.getByPlaceholderText("Brand name…"), "X");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Brand name…").closest("form")!); });
    await screen.findByText(/The database is read-only/);
    cleanup();

    responder = backend((m) => { if (m === "brandsystem.list") throw new Error("The core process is not running."); });
    render(<BrandSystems />);
    await screen.findByText(/The core process is not running/);
    cleanup();

    responder = backend((m) => { if (m === "brandsystem.exportTokens") throw new Err("Core call failed.", "No fonts set."); });
    await open();
    await click(screen.getByText("Export tokens"));
    await screen.findByText(/No fonts set/);
  });

  it("only the latest font search is shown, and a failed one is reported", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => {
      if (m !== "font.list") return inner(m, p);
      return p.query === "ro" ? gate.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }] })) : { fonts: [{ id: "new", fileName: "NEW-RESULT.ttf" }] };
    };
    await open();
    await click(roleButton("Accent"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await sleep(350);
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await screen.findByText("NEW-RESULT.ttf");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();

    responder = backend((m) => { if (m === "font.list") throw new Error("search index is rebuilding"); });
    await change(screen.getByPlaceholderText("Search fonts..."), "xyz");
    await screen.findByText(/search index is rebuilding/, undefined, { timeout: 2000 });
    expect(screen.queryByText("Searching…")).toBeNull();
  });
});
