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

import { Collections } from "./Collections";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const F = (id: string, file_name: string) => ({ id, file_name, style_name: null });
let collections: { id: string; name: string; description: null }[];
let members: Record<string, ReturnType<typeof F>[]>;
let nextId: number;

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "collection.list": return { collections };
      case "collection.create": { const c = { id: `c${nextId++}`, name: p.name, description: null }; collections = [...collections, c]; members[c.id] = []; return { collection: c }; }
      case "collection.delete": collections = collections.filter((c) => c.id !== p.id); delete members[p.id]; return {};
      case "collection.listFonts": return { fonts: members[p.collectionId] ?? [] };
      case "collection.addFont": (members[p.collectionId] ??= []).push(F(p.fontId, p.fontId === "lato" ? "Lato.ttf" : "Roboto.ttf")); return {};
      case "collection.removeFont": members[p.collectionId] = (members[p.collectionId] ?? []).filter((f) => f.id !== p.fontId); return {};
      case "font.list": return { fonts: [{ id: "roboto", fileName: "Roboto.ttf" }, { id: "lato", fileName: "Lato.ttf" }] };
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
  collections = [{ id: "c1", name: "Favourites", description: null }, { id: "c2", name: "Serifs", description: null }];
  members = { c1: [F("roboto", "Roboto.ttf")], c2: [F("garamond", "Garamond.ttf")] };
  nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

async function open(name = "Favourites") {
  render(<Collections />);
  await click(await screen.findByText(name));
}

describe("Collections - basics", () => {
  it("opens a collection and lists its fonts", async () => {
    await open();
    await screen.findByText("Roboto.ttf");
    expect(named("collection.listFonts")[0].params).toEqual({ collectionId: "c1" });
  });

  it("creates a collection with the trimmed name and opens it", async () => {
    render(<Collections />);
    await screen.findByText("Favourites");
    await click(screen.getByRole("button", { name: "New collection" }));
    await change(screen.getByPlaceholderText("Collection name…"), "  Display faces  ");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Collection name…").closest("form")!); });
    await waitFor(() => expect(named("collection.create")[0].params).toEqual({ name: "Display faces" }));
    await screen.findByText("No fonts in this collection yet.");
  });

  it("adds a font (not offering ones already in it) and removes one", async () => {
    await open();
    await screen.findByText("Roboto.ttf");
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "r");
    await screen.findByText("Lato.ttf", { selector: "button" });
    expect(screen.queryByText("Roboto.ttf", { selector: "button" })).toBeNull();      // already in the collection
    await click(screen.getByText("Lato.ttf", { selector: "button" }));
    await waitFor(() => expect(named("collection.addFont")[0].params).toEqual({ collectionId: "c1", fontId: "lato" }));
    await screen.findByText("Lato.ttf", { selector: "p" });
    await click(screen.getAllByLabelText("Remove from collection")[0]);
    await waitFor(() => expect(named("collection.removeFont")[0].params).toEqual({ collectionId: "c1", fontId: "roboto" }));
    await waitFor(() => expect(screen.queryByText("Roboto.ttf")).toBeNull());
  });
});

describe("Collections - switching, deleting, searching", () => {
  it("switching quickly: a slow answer for the OLD collection never shows under the new one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "collection.listFonts" && p.collectionId === "c1" ? gate.then(() => inner(m, p)) : inner(m, p));
    render(<Collections />);
    await click(await screen.findByText("Favourites"));
    await click(screen.getByText("Serifs"));
    await screen.findByText("Garamond.ttf");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
    expect(screen.getByText("Garamond.ttf")).toBeTruthy();
  });

  it("while the new collection is still loading, the previous collection's fonts are not shown under its name", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "collection.listFonts" && p.collectionId === "c2" ? gate.then(() => inner(m, p)) : inner(m, p));
    await open();
    await screen.findByText("Roboto.ttf");
    await click(screen.getByText("Serifs"));
    expect(screen.queryByText("Roboto.ttf")).toBeNull();           // c2 has not answered yet
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByText("Garamond.ttf");
  });

  it("a collection that fails to open shows why, and never leaves the previous collection's fonts under the new name", async () => {
    responder = backend((m, p) => { if (m === "collection.listFonts" && p.collectionId === "c2") throw new Err("Core call failed.", "That collection is damaged."); });
    await open();
    await screen.findByText("Roboto.ttf");
    await click(screen.getByText("Serifs"));
    await screen.findByText(/That collection is damaged/);
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
  });

  it("asks before deleting a collection ('no' does nothing); deleting the open one clears the screen", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open();
    await screen.findByText("Roboto.ttf");
    await click(screen.getAllByTitle("Delete collection")[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("collection.delete").length).toBe(0);
    confirm.mockReturnValue(true);
    await click(screen.getAllByTitle("Delete collection")[0]);
    await screen.findByText(/Curate hand-picked groups of fonts/);
    expect(screen.queryByText("Roboto.ttf")).toBeNull();
    expect(collections.map((c) => c.id)).toEqual(["c2"]);
  });

  it("only the latest font search is shown", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => {
      if (m !== "font.list") return inner(m, p);
      return p.query === "ro" ? gate.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }] })) : { fonts: [{ id: "new", fileName: "NEW-RESULT.ttf" }] };
    };
    await open();
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await sleep(350);
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await screen.findByText("NEW-RESULT.ttf");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();
  });
});

describe("Collections - failures are shown, not swallowed", () => {
  it("a failed 'new collection' is shown even though no collection is open", async () => {
    responder = backend((m) => { if (m === "collection.create") throw new Err("Core call failed.", "The database is read-only."); });
    render(<Collections />);
    await screen.findByText("Favourites");
    await click(screen.getByRole("button", { name: "New collection" }));
    await change(screen.getByPlaceholderText("Collection name…"), "X");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Collection name…").closest("form")!); });
    await screen.findByText(/The database is read-only/);
  });

  it("a failed list at start-up is shown", async () => {
    responder = backend((m) => { if (m === "collection.list") throw new Error("The core process is not running."); });
    render(<Collections />);
    await screen.findByText(/The core process is not running/);
  });

  it("failed add / remove / delete are shown with the core's reason (non-core errors too)", async () => {
    await open();
    await screen.findByText("Roboto.ttf");
    responder = backend((m) => { if (m === "collection.removeFont") throw new Err("Core call failed.", "Collection is locked."); });
    await click(screen.getByLabelText("Remove from collection"));
    await screen.findByText(/Collection is locked/);
    expect(screen.getByText("Roboto.ttf")).toBeTruthy();

    vi.spyOn(window, "confirm").mockReturnValue(true);
    responder = backend((m) => { if (m === "collection.delete") throw new Error("disk full"); });
    await click(screen.getAllByTitle("Delete collection")[0]);
    await screen.findByText(/disk full/);
    expect(collections.length).toBe(2);                       // the failed delete really changed nothing

    responder = backend((m) => { if (m === "collection.addFont") throw new Error("not a font"); });
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "la");
    await click(await screen.findByText("Lato.ttf", { selector: "button" }));
    await screen.findByText(/not a font/);
  });

  it("a failed font search is shown instead of an endless 'Searching…'", async () => {
    await open();
    responder = backend((m) => { if (m === "font.list") throw new Error("search index is rebuilding"); });
    await click(screen.getByText("Add font"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await screen.findByText(/search index is rebuilding/, undefined, { timeout: 2000 });
    expect(screen.queryByText("Searching…")).toBeNull();
  });
});

describe("Collections - staying up to date", () => {
  it("picks up a collection made on ANOTHER screen (e.g. from the basket) when you come back", async () => {
    const { rerender } = render(<Collections active />);
    await screen.findByText("Favourites");
    rerender(<Collections active={false} />);
    collections = [...collections, { id: "c3", name: "From the basket", description: null }];
    expect(screen.queryByText("From the basket")).toBeNull();
    rerender(<Collections active />);
    await screen.findByText("From the basket");
  });

  it("the open collection's fonts are reloaded too when you come back", async () => {
    const { rerender } = render(<Collections active />);
    await click(await screen.findByText("Favourites"));
    await screen.findByText("Roboto.ttf");
    rerender(<Collections active={false} />);
    members.c1 = [...members.c1, F("lato", "Lato.ttf")];     // added from the basket meanwhile (a NEW array, as a real reply would be)
    rerender(<Collections active />);
    await screen.findByText("Lato.ttf");
  });
});
