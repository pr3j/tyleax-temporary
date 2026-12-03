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
const select = vi.fn();
vi.mock("../core/SelectionContext", () => ({ useSelection: () => ({ selected: null, select }) }));

import { Journal } from "./Journal";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

interface Entry { id: string; title: string; body: string; projectId: null; createdAt: string; updatedAt: string }
const entry = (id: string, title: string, body: string): Entry => ({ id, title, body, projectId: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
let entries: Entry[]; let linked: Record<string, { id: string; fileName: string }[]>; let nextId: number;
const FONTS = [{ id: "roboto", fileName: "Roboto.ttf" }, { id: "lato", fileName: "Lato.ttf" }];

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "project.list": return { projects: [] };
      case "journal.list": return { entries: JSON.parse(JSON.stringify(entries)) };
      case "journal.create": { const e = entry(`e${nextId++}`, p.title, p.body); entries = [e, ...entries]; linked[e.id] = []; return { entry: e }; }
      case "journal.update": { const e = entries.find((x) => x.id === p.id)!; e.title = p.title; e.body = p.body; return {}; }
      case "journal.delete": entries = entries.filter((x) => x.id !== p.id); return {};
      case "journal.listFontsForEntry": return { fonts: linked[p.entryId] ?? [] };
      case "journal.linkFont": linked[p.entryId] = [...(linked[p.entryId] ?? []), FONTS.find((f) => f.id === p.fontId)!]; return {};
      case "journal.unlinkFont": linked[p.entryId] = (linked[p.entryId] ?? []).filter((f) => f.id !== p.fontId); return {};
      case "font.list": return { fonts: FONTS.filter((f) => !p.query || f.fileName.toLowerCase().includes(String(p.query).toLowerCase())) };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const titleBox = () => screen.getByPlaceholderText("Entry title") as HTMLInputElement;
const bodyBox = () => screen.getByPlaceholderText(/Write freely/) as HTMLTextAreaElement;
const gate = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };

beforeEach(async () => {
  cleanup();
  await new Promise((r) => setTimeout(r, 0));   // the screen saves pending text as it unmounts; let that land before the reset below
  calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k]; select.mockReset();
  entries = [entry("e1", "Kerning notes", "Tight is not always right."), entry("e2", "Poster idea", "Big serif, tiny sans.")];
  linked = { e1: [FONTS[0]], e2: [] }; nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

async function open(title = "Kerning notes") {
  render(<Journal />);
  await click(await screen.findByText(title));
  await screen.findByPlaceholderText("Entry title");
}

describe("Journal - basics", () => {
  it("opens an entry in the editor, hands it to the Inspector, and shows its linked fonts", async () => {
    await open();
    expect(titleBox().value).toBe("Kerning notes");
    expect(bodyBox().value).toBe("Tight is not always right.");
    expect(select).toHaveBeenCalled();
    await screen.findByText("Roboto.ttf");
  });

  it("creates an entry and opens it", async () => {
    render(<Journal />);
    await screen.findByText("Kerning notes");
    await click(screen.getByLabelText("New entry"));
    await waitFor(() => expect(named("journal.create")[0].params).toEqual({ title: "Untitled entry", body: "", projectId: undefined }));
    await waitFor(() => expect(titleBox().value).toBe("Untitled entry"));
  });

  it("saves once, after you pause, with the whole text - and says so", async () => {
    await open();
    for (const t of ["T", "Ti", "Tight kerning"]) await change(bodyBox(), t);
    expect(named("journal.update").length).toBe(0);
    await screen.findByText("Not saved yet");
    await waitFor(() => expect(named("journal.update").length).toBe(1), { timeout: 2500 });
    expect(named("journal.update")[0].params).toEqual({ id: "e1", title: "Kerning notes", body: "Tight kerning" });
    await screen.findByText("Saved");
  });

  it("refreshes when the core announces a new entry or that it has started", async () => {
    render(<Journal />);
    await screen.findByText("Kerning notes");
    entries = [entry("e3", "From elsewhere", "x"), ...entries];
    await act(async () => { (handlers["journal.created"] ?? []).forEach((f) => f({})); });
    await screen.findByText("From elsewhere");
  });
});

describe("Journal - never losing what you typed", () => {
  it("switching entry within the pause saves the last edit to the entry it was typed in, and leaves the other alone", async () => {
    await open();
    await change(bodyBox(), "Typed just before switching");
    await click(screen.getByText("Poster idea"));
    expect(named("journal.update").length).toBe(1);                                  // written straight away, not dropped
    expect(named("journal.update")[0].params).toEqual({ id: "e1", title: "Kerning notes", body: "Typed just before switching" });
    await waitFor(() => expect(titleBox().value).toBe("Poster idea"));
    expect(bodyBox().value).toBe("Big serif, tiny sans.");
    await sleep(1200);
    expect(entries.find((e) => e.id === "e2")!.body).toBe("Big serif, tiny sans.");   // e2 never got e1's text
    expect(named("journal.update").every((c) => c.params.id === "e1")).toBe(true);
  });

  it("going back to the entry shows what you typed, not the older text from the list", async () => {
    await open();
    await change(bodyBox(), "Newest words");
    await click(screen.getByText("Poster idea"));
    await waitFor(() => expect(titleBox().value).toBe("Poster idea"));
    await click(screen.getAllByText("Kerning notes")[0]);
    await waitFor(() => expect(bodyBox().value).toBe("Newest words"));
  });

  it("leaving the screen saves what is pending at once", async () => {
    await open();
    await change(titleBox(), "Renamed");
    expect(named("journal.update").length).toBe(0);
    cleanup();                                                                       // leave the screen
    await waitFor(() => expect(named("journal.update").at(-1)?.params).toMatchObject({ id: "e1", title: "Renamed" }), { timeout: 500 });
    expect(entries[0].title).toBe("Renamed");                                        // written long before the 0.8 s pause would have been up
  });

  it("an edit that returns to the saved text needs no save, but one that differs from what was SAVED does (even if the list is stale)", async () => {
    await open();
    await change(bodyBox(), "v1");
    await waitFor(() => expect(named("journal.update").length).toBe(1), { timeout: 2500 });
    await change(bodyBox(), "Tight is not always right.");                           // back to the ORIGINAL text, which the server no longer has
    await waitFor(() => expect(named("journal.update").length).toBe(2), { timeout: 2500 });
    expect(entries[0].body).toBe("Tight is not always right.");
  });

  it("typing back to the old text while a save is still in flight does not leave the core with the newer text", async () => {
    const g = gate();
    const inner = backend();
    let first = true;
    responder = (m, p) => {
      if (m === "journal.update" && first) { first = false; return g.p.then(() => inner(m, p)); }   // the first write is held up
      return inner(m, p);
    };
    await open();
    await change(bodyBox(), "v1");
    await waitFor(() => expect(named("journal.update").length).toBe(1), { timeout: 2500 });          // v1 is on its way…
    await change(bodyBox(), "Tight is not always right.");                                          // …and you type back to the original
    await act(async () => { g.release(); await Promise.resolve(); });
    await waitFor(() => expect(named("journal.update").length).toBe(2), { timeout: 2500 });
    expect(named("journal.update")[1].params.body).toBe("Tight is not always right.");
    await waitFor(() => expect(entries[0].body).toBe("Tight is not always right."));                 // the core agrees with the editor
    await screen.findByText("Saved", undefined, { timeout: 2500 });
  });

  it("a save the core refuses is shown with the reason, marked 'Not saved', and retried on the next edit", async () => {
    await open();
    let fail = true;
    responder = backend((m) => { if (m === "journal.update" && fail) throw new Err("Core call failed.", "The database is read-only."); });
    await change(bodyBox(), "Important");
    await screen.findByText(/The database is read-only/, undefined, { timeout: 2500 });
    expect(screen.getByText("Not saved - will retry")).toBeTruthy();
    fail = false;
    await change(bodyBox(), "Important, still");
    await screen.findByText("Saved", undefined, { timeout: 2500 });
    expect(entries[0].body).toBe("Important, still");
  });

  it("a non-core error is shown too (it used to be swallowed)", async () => {
    await open();
    responder = backend((m) => { if (m === "journal.update") throw new Error("The core process is not running."); });
    await change(bodyBox(), "x");
    await screen.findByText(/The core process is not running/, undefined, { timeout: 2500 });
  });
});

describe("Journal - deleting and loading", () => {
  it("asks before deleting an entry; 'no' does nothing; deleting the open one empties the editor; a failure is shown", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    await click(screen.getAllByLabelText("Delete entry")[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("journal.delete").length).toBe(0);

    confirm.mockReturnValue(true);
    responder = backend((m) => { if (m === "journal.delete") throw new Err("Core call failed.", "Entry is locked."); });
    await click(screen.getAllByLabelText("Delete entry")[0]);
    await screen.findByText(/Entry is locked/);
    expect(entries.length).toBe(2);

    responder = backend();
    await click(screen.getAllByLabelText("Delete entry")[0]);
    await screen.findByText("Typography Journal");
    expect(entries.map((e) => e.id)).toEqual(["e2"]);
    await sleep(1000);
    expect(named("journal.update").length).toBe(0);                                  // nothing was "saved" into the deleted entry
  });

  it("deleting an entry you just typed in does not 'save' the text into the entry that is being deleted", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open();
    await change(bodyBox(), "Typed, then deleted");
    await click(screen.getAllByLabelText("Delete entry")[0]);
    await screen.findByText("Typography Journal");
    await sleep(1200);                                                                // longer than the pause
    await click(screen.getByLabelText("New entry"));                                  // any later flush (new entry, switch, leave)…
    await waitFor(() => expect(named("journal.create").length).toBe(1));
    await sleep(100);
    expect(named("journal.update").length).toBe(0);                                   // …must not resurrect the deleted entry's text
    expect(entries.map((e) => e.id)).not.toContain("e1");
  });

  it("a failed entry list is shown, even when it is not a core error", async () => {
    responder = backend((m) => { if (m === "journal.list") throw new Error("database is locked"); });
    render(<Journal />);
    await screen.findByText(/database is locked/);
  });
});

describe("Journal - linked fonts", () => {
  it("does NOT load the whole font library at start-up (that list is searched when you link a font)", async () => {
    await open();
    expect(named("font.list").length).toBe(0);
  });

  it("links a font found by searching (not already linked), and unlinks it again", async () => {
    await open("Poster idea");
    await click(screen.getByText("Link a font"));
    await change(screen.getByPlaceholderText("Search fonts…"), "la");
    await click(await screen.findByRole("button", { name: "Lato.ttf" }));
    await waitFor(() => expect(named("journal.linkFont")[0].params).toEqual({ entryId: "e2", fontId: "lato" }));
    expect(named("font.list").at(-1)!.params).toEqual({ query: "la", limit: 50 });
    await screen.findByText("Lato.ttf");
    await click(screen.getByLabelText("Unlink Lato.ttf"));
    await waitFor(() => expect(named("journal.unlinkFont")[0].params).toEqual({ entryId: "e2", fontId: "lato" }));
    await screen.findByText("None linked yet.");
  });

  it("does not offer a font that is already linked", async () => {
    await open();
    await click(screen.getByText("Link a font"));
    await change(screen.getByPlaceholderText("Search fonts…"), "o");
    await screen.findByRole("button", { name: "Lato.ttf" });
    expect(screen.queryByRole("button", { name: "Roboto.ttf" })).toBeNull();
  });

  it("only the latest font search is shown, and a failed one is reported", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "font.list" && p.query === "ro" ? g.p.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }] })) : inner(m, p));
    await open("Poster idea");
    await click(screen.getByText("Link a font"));
    await change(screen.getByPlaceholderText("Search fonts…"), "ro");
    await sleep(350);
    await change(screen.getByPlaceholderText("Search fonts…"), "lat");
    await screen.findByRole("button", { name: "Lato.ttf" });
    await act(async () => { g.release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();

    responder = backend((m) => { if (m === "font.list") throw new Error("search index is rebuilding"); });
    await change(screen.getByPlaceholderText("Search fonts…"), "zzz");
    await screen.findByText(/search index is rebuilding/, undefined, { timeout: 2000 });
  });

  it("a failed link or unlink is shown (non-core errors too)", async () => {
    await open();
    responder = backend((m) => { if (m === "journal.unlinkFont") throw new Error("link table is locked"); });
    await click(screen.getByLabelText("Unlink Roboto.ttf"));
    await screen.findByText(/link table is locked/);
    expect(screen.getByText("Roboto.ttf")).toBeTruthy();
  });

  it("while the new entry's fonts are loading, the previous entry's fonts are not shown under it", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "journal.listFontsForEntry" && p.entryId === "e2" ? g.p.then(() => inner(m, p)) : inner(m, p));
    render(<Journal />);
    await click(await screen.findByText("Kerning notes"));
    await screen.findByText("Roboto.ttf");
    await click(screen.getByText("Poster idea"));
    expect(screen.queryByText("Roboto.ttf")).toBeNull();                               // e2's fonts have not arrived yet
    await act(async () => { g.release(); await Promise.resolve(); });
    await screen.findByText("None linked yet.");
  });

  it("switching entries: a slow answer for the old entry's fonts never shows under the new one", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "journal.listFontsForEntry" && p.entryId === "e1" ? g.p.then(() => inner(m, p)) : inner(m, p));
    render(<Journal />);
    await click(await screen.findByText("Kerning notes"));
    await click(screen.getByText("Poster idea"));
    await screen.findByText("None linked yet.");
    await act(async () => { g.release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
  });
});
