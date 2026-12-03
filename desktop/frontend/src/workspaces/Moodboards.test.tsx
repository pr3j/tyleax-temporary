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
vi.mock("../core/useFontFace", () => ({ useFontFace: (id: string | null) => ({ fontFamily: id ? `face-${id}` : null, loading: false }) }));

import { Moodboards } from "./Moodboards";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

// jsdom has no pointer capture; the component only needs the call not to throw.
(HTMLElement.prototype as any).setPointerCapture = vi.fn();

interface Item { id: string; itemType: string; content: any; x: number; y: number; width: number; height: number }
let boards: { id: string; name: string }[];
let itemsByBoard: Record<string, Item[]>;
let nextId: number;

const item = (id: string, itemType: string, content: any, over: Partial<Item> = {}): Item => ({ id, itemType, content, x: 40, y: 40, width: 180, height: 110, ...over });

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    const find = (id: string) => { for (const list of Object.values(itemsByBoard)) { const it = list.find((i) => i.id === id); if (it) return it; } return undefined; };
    switch (method) {
      case "project.list": return { projects: [] };
      case "moodboard.listBoards": return { boards };
      case "moodboard.createBoard": { const b = { id: `b${nextId++}`, name: p.name }; boards = [...boards, b]; itemsByBoard[b.id] = []; return { board: b }; }
      case "moodboard.deleteBoard": boards = boards.filter((b) => b.id !== p.id); delete itemsByBoard[p.id]; return {};
      case "moodboard.listItems": return { items: itemsByBoard[p.boardId] ?? [] };
      case "moodboard.addItem": (itemsByBoard[p.boardId] ??= []).push(item(`i${nextId++}`, p.itemType, p.content, { x: p.x, y: p.y, width: p.width, height: p.height })); return {};
      case "moodboard.deleteItem": for (const k of Object.keys(itemsByBoard)) itemsByBoard[k] = itemsByBoard[k].filter((i) => i.id !== p.id); return {};
      case "moodboard.updateItemContent": { const it = find(p.id); if (it) it.content = p.content; return {}; }
      case "moodboard.updateItemPosition": { const it = find(p.id); if (it) Object.assign(it, { x: p.x, y: p.y, width: p.width, height: p.height }); return {}; }
      case "moodboard.uploadImage": return { content: { path: "/img/a.png", mime: "image/png" } };
      case "moodboard.getImage": return { dataUri: "data:image/png;base64,AAAA" };
      case "font.list": return { fonts: [{ id: "roboto", fileName: "Roboto.ttf" }] };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const itemEl = (id: string) => screen.getByTestId(`item-${id}`);
const canvas = () => screen.getByTestId("canvas");

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  boards = [{ id: "b1", name: "Brand direction" }, { id: "b2", name: "Poster ideas" }];
  itemsByBoard = {
    b1: [item("t1", "text", { text: "Warm and confident" }), item("c1", "color", { hex: "#C9A227" }, { x: 300 }), item("f1", "font_sample", { fontId: "roboto", fontName: "Roboto.ttf", text: "Aa" }, { x: 40, y: 200 })],
    b2: [item("t2", "text", { text: "Big type" })],
  };
  nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

async function openBoard(name = "Brand direction") {
  render(<Moodboards />);
  await click(await screen.findByText(name));
  await screen.findByTestId("canvas");
}

describe("Moodboards - basics", () => {
  it("opens a board and draws its notes, colours and font samples", async () => {
    await openBoard();
    await screen.findByText("Warm and confident");
    expect(screen.getByText("#C9A227")).toBeTruthy();
    expect(screen.getByText("Roboto.ttf")).toBeTruthy();
    expect(screen.getByText("Aa").style.fontFamily).toBe("face-roboto");
    expect(itemEl("c1").style.left).toBe("300px");
  });

  it("creates a board with the trimmed name and opens it", async () => {
    render(<Moodboards />);
    await screen.findByText("Brand direction");
    await click(screen.getAllByRole("button").find((b) => b.querySelector("svg[data-icon='plus']") && !b.textContent)!);
    await change(screen.getByPlaceholderText("Board name…"), "  Packaging  ");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Board name…").closest("form")!); });
    await waitFor(() => expect(named("moodboard.createBoard")[0].params).toEqual({ name: "Packaging", projectId: undefined }));
    await screen.findByText("Add a note, color, or font sample to get started.");
  });

  it("adds a note, a colour and a font sample with the right content", async () => {
    await openBoard("Poster ideas");
    await click(screen.getByText("Note"));
    await click(screen.getByText("Color"));
    await click(screen.getByText("Font sample"));
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await click(await screen.findByText("Roboto.ttf"));
    await waitFor(() => expect(named("moodboard.addItem").length).toBe(3));
    const [note, color, font] = named("moodboard.addItem").map((c) => c.params);
    expect(note).toMatchObject({ boardId: "b2", itemType: "text", content: { text: "New note" }, width: 180, height: 110 });
    expect(color).toMatchObject({ itemType: "color", content: { hex: "#C9A227" }, width: 100, height: 100 });
    expect(font).toMatchObject({ itemType: "font_sample", content: { fontId: "roboto", fontName: "Roboto.ttf", text: "Aa" } });
    await waitFor(() => expect(screen.getAllByText("New note").length).toBe(1));
  });

  it("deleting an item removes it", async () => {
    await openBoard("Poster ideas");
    await click(screen.getByLabelText("Delete item"));
    await waitFor(() => expect(named("moodboard.deleteItem")[0].params).toEqual({ id: "t2" }));
    await waitFor(() => expect(screen.queryByText("Big type")).toBeNull());
  });
});

describe("Moodboards - switching boards and deleting them", () => {
  it("switching quickly: a slow answer for the OLD board never shows under the new one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "moodboard.listItems" && p.boardId === "b1" ? gate.then(() => inner(m, p)) : inner(m, p));
    render(<Moodboards />);
    await click(await screen.findByText("Brand direction"));     // its items are stuck at the gate
    await click(screen.getByText("Poster ideas"));
    await screen.findByText("Big type");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("Warm and confident")).toBeNull();
    expect(screen.getByText("Big type")).toBeTruthy();
  });

  it("a board that fails to open shows why, and the previous board's items are not left on screen", async () => {
    responder = backend((m, p) => { if (m === "moodboard.listItems" && p.boardId === "b2") throw new Err("Core call failed.", "That board is damaged."); });
    await openBoard();
    await screen.findByText("Warm and confident");
    await click(screen.getByText("Poster ideas"));
    await screen.findByText(/That board is damaged/);
    expect(screen.queryByText("Warm and confident")).toBeNull();
  });

  it("asks before deleting a board and does nothing on 'no'", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await openBoard();
    await click(screen.getAllByTitle("Delete board")[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("moodboard.deleteBoard").length).toBe(0);
    expect(screen.getByText("Warm and confident")).toBeTruthy();
  });

  it("deleting the open board clears the canvas", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openBoard();
    await click(screen.getAllByTitle("Delete board")[0]);
    await screen.findByText("Collect color, notes, and type specimens for a project's direction - drag items freely to arrange them.");
    expect(screen.queryByText("Warm and confident")).toBeNull();
    expect(boards.map((b) => b.id)).toEqual(["b2"]);
  });

  it("only the latest font search is shown", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => {
      if (m !== "font.list") return inner(m, p);
      return p.query === "ro" ? gate.then(() => ({ fonts: [{ id: "old", fileName: "OLD-RESULT.ttf" }] })) : { fonts: [{ id: "new", fileName: "NEW-RESULT.ttf" }] };
    };
    await openBoard();
    await click(screen.getByText("Font sample"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await sleep(350);
    await change(screen.getByPlaceholderText("Search fonts..."), "rob");
    await screen.findByText("NEW-RESULT.ttf");
    await act(async () => { release(); await Promise.resolve(); });
    await sleep(50);
    expect(screen.queryByText("OLD-RESULT.ttf")).toBeNull();
  });
});

describe("Moodboards - failures are shown, not swallowed", () => {
  it("a failed board creation is shown even though no board is open", async () => {
    responder = backend((m) => { if (m === "moodboard.createBoard") throw new Err("Core call failed.", "The database is read-only."); });
    render(<Moodboards />);
    await screen.findByText("Brand direction");
    await click(screen.getAllByRole("button").find((b) => b.querySelector("svg[data-icon='plus']") && !b.textContent)!);
    await change(screen.getByPlaceholderText("Board name…"), "X");
    await act(async () => { fireEvent.submit(screen.getByPlaceholderText("Board name…").closest("form")!); });
    await screen.findByText(/The database is read-only/);
  });

  it("a failed board list at start-up is shown", async () => {
    responder = backend((m) => { if (m === "moodboard.listBoards") throw new Error("The core process is not running."); });
    render(<Moodboards />);
    await screen.findByText(/The core process is not running/);
  });

  it("failed add / delete / save are shown with the core's reason", async () => {
    await openBoard("Poster ideas");
    responder = backend((m) => { if (m === "moodboard.addItem") throw new Err("Core call failed.", "Board is full."); });
    await click(screen.getByText("Note"));
    await screen.findByText(/Board is full/);
    responder = backend((m) => { if (m === "moodboard.deleteItem") throw new Error("item is locked"); });
    await click(screen.getByLabelText("Delete item"));
    await screen.findByText(/item is locked/);
  });

  it("a failed font search is shown instead of an endless 'Searching…'", async () => {
    await openBoard();
    responder = backend((m) => { if (m === "font.list") throw new Error("search index is rebuilding"); });
    await click(screen.getByText("Font sample"));
    await change(screen.getByPlaceholderText("Search fonts..."), "ro");
    await screen.findByText(/search index is rebuilding/, undefined, { timeout: 2000 });
    expect(screen.queryByText("Searching…")).toBeNull();
  });
});

describe("Moodboards - images", () => {
  const pick = async (file: File) => {
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
  };

  it("uploads an image and adds it to the board", async () => {
    await openBoard("Poster ideas");
    await pick(new File([new Uint8Array([1, 2, 3])], "logo.PNG", { type: "image/png" }));
    await waitFor(() => expect(named("moodboard.uploadImage").length).toBe(1));
    expect(named("moodboard.uploadImage")[0].params).toMatchObject({ extension: "PNG" });
    await waitFor(() => expect(named("moodboard.addItem")[0].params).toMatchObject({ itemType: "image", content: { path: "/img/a.png", mime: "image/png" } }));
  });

  it("refuses an image over the 10 MB limit straight away, without reading or sending it", async () => {
    await openBoard("Poster ideas");
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "huge.png", { type: "image/png" });
    await pick(big);
    await screen.findByText(/over the 10 MB limit/);
    expect(named("moodboard.uploadImage").length).toBe(0);
  });

  it("shows the core's reason when an upload is refused", async () => {
    await openBoard("Poster ideas");
    responder = backend((m) => { if (m === "moodboard.uploadImage") throw new Err("Core call failed.", "That is not a supported image type."); });
    await pick(new File([new Uint8Array([1])], "x.bmp", { type: "image/bmp" }));
    await screen.findByText(/not a supported image type/);
  });

  it("does not show a spinning trash can while uploading", async () => {
    await openBoard("Poster ideas");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "moodboard.uploadImage" ? gate.then(() => inner(m, p)) : inner(m, p));
    await pick(new File([new Uint8Array([1])], "x.png", { type: "image/png" }));
    const button = await screen.findByText("Uploading…");
    expect(button.closest("button")!.querySelector("svg[data-icon='trash']")).toBeNull();
    await act(async () => { release(); await Promise.resolve(); });
  });
});

describe("Moodboards - editing a note", () => {
  const edit = async (id: string) => { await act(async () => { fireEvent.doubleClick(itemEl(id)); }); return itemEl(id).querySelector("textarea") as HTMLTextAreaElement; };

  it("double-click edits, Enter saves once - even if the box also loses focus straight after", async () => {
    await openBoard("Poster ideas");
    const box = await edit("t2");
    expect(box).toBeTruthy();
    fireEvent.change(box, { target: { value: "Even bigger type" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); fireEvent.blur(box); });
    await screen.findByText("Even bigger type");
    await sleep(50);
    expect(named("moodboard.updateItemContent").length).toBe(1);
    expect(named("moodboard.updateItemContent")[0].params).toEqual({ id: "t2", content: { text: "Even bigger type" } });
    expect(itemEl("t2").querySelector("textarea")).toBeNull();
  });

  it("the new text appears at once, before the core has answered", async () => {
    await openBoard("Poster ideas");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "moodboard.updateItemContent" ? gate.then(() => inner(m, p)) : inner(m, p));
    const box = await edit("t2");
    fireEvent.change(box, { target: { value: "Instant" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    expect(screen.getByText("Instant")).toBeTruthy();
    await act(async () => { release(); await Promise.resolve(); });
  });

  it("a failed save is shown and the old text comes back", async () => {
    await openBoard("Poster ideas");
    responder = backend((m) => { if (m === "moodboard.updateItemContent") throw new Err("Core call failed.", "Note is read-only."); });
    const box = await edit("t2");
    fireEvent.change(box, { target: { value: "Lost" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await screen.findByText(/Note is read-only/);
    await waitFor(() => expect(screen.getByText("Big type")).toBeTruthy());
  });

  it("pressing inside the text box does not start dragging the card (so you can place the caret and select text)", async () => {
    await openBoard("Poster ideas");
    const box = await edit("t2");
    await act(async () => {
      fireEvent.pointerDown(box, { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 300, clientY: 300, pointerId: 1 });
      fireEvent.pointerUp(canvas(), { clientX: 300, clientY: 300, pointerId: 1 });
    });
    expect(itemEl("t2").style.left).toBe("40px");
    expect(named("moodboard.updateItemPosition").length).toBe(0);
  });
});

describe("Moodboards - dragging and resizing", () => {
  it("dragging moves the card and saves its position once, when you let go", async () => {
    await openBoard("Poster ideas");
    await act(async () => {
      fireEvent.pointerDown(itemEl("t2"), { clientX: 100, clientY: 100, button: 0, pointerId: 1 });   // grab 60,60 into the card (at 40,40)
      fireEvent.pointerMove(canvas(), { clientX: 130, clientY: 120, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 160, clientY: 150, pointerId: 1 });
    });
    expect(itemEl("t2").style.left).toBe("100px");
    expect(itemEl("t2").style.top).toBe("90px");
    expect(named("moodboard.updateItemPosition").length).toBe(0);                                       // nothing saved mid-drag
    await act(async () => { fireEvent.pointerUp(canvas(), { clientX: 160, clientY: 150, pointerId: 1 }); });
    await waitFor(() => expect(named("moodboard.updateItemPosition").length).toBe(1));
    expect(named("moodboard.updateItemPosition")[0].params).toEqual({ id: "t2", x: 100, y: 90, width: 180, height: 110 });
  });

  it("a plain click does not write anything", async () => {
    await openBoard("Poster ideas");
    await act(async () => {
      fireEvent.pointerDown(itemEl("t2"), { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
      fireEvent.pointerUp(canvas(), { clientX: 100, clientY: 100, pointerId: 1 });
    });
    await sleep(50);
    expect(named("moodboard.updateItemPosition").length).toBe(0);
  });

  it("only the primary button drags (a right-click must not pick the card up)", async () => {
    await openBoard("Poster ideas");
    await act(async () => {
      fireEvent.pointerDown(itemEl("t2"), { clientX: 100, clientY: 100, button: 2, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 200, clientY: 200, pointerId: 1 });
    });
    expect(itemEl("t2").style.left).toBe("40px");
  });

  it("a cancelled drag (the pointer was taken away) ends cleanly instead of sticking to the cursor", async () => {
    await openBoard("Poster ideas");
    await act(async () => {
      fireEvent.pointerDown(itemEl("t2"), { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 150, clientY: 150, pointerId: 1 });
      fireEvent.pointerCancel(canvas(), { pointerId: 1 });
    });
    await waitFor(() => expect(named("moodboard.updateItemPosition").length).toBe(1));
    await act(async () => { fireEvent.pointerMove(canvas(), { clientX: 400, clientY: 400, pointerId: 1 }); });
    expect(itemEl("t2").style.left).toBe("90px");                                                       // it stayed where the drag stopped
  });

  it("resizing respects the minimum size and saves once", async () => {
    await openBoard("Poster ideas");
    const handle = itemEl("t2").querySelector("[title='Drag to resize']")!;
    await act(async () => {
      fireEvent.pointerDown(handle, { clientX: 200, clientY: 200, button: 0, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 260, clientY: 230, pointerId: 1 });
    });
    expect(itemEl("t2").style.width).toBe("240px");
    expect(itemEl("t2").style.height).toBe("140px");
    await act(async () => { fireEvent.pointerMove(canvas(), { clientX: -500, clientY: -500, pointerId: 1 }); });
    expect(itemEl("t2").style.width).toBe("120px");                                                     // text minimum
    expect(itemEl("t2").style.height).toBe("80px");
    await act(async () => { fireEvent.pointerUp(canvas(), { pointerId: 1 }); });
    await waitFor(() => expect(named("moodboard.updateItemPosition").length).toBe(1));
  });

  it("a position that could not be saved is reported and the card goes back", async () => {
    await openBoard("Poster ideas");
    responder = backend((m) => { if (m === "moodboard.updateItemPosition") throw new Err("Core call failed.", "Disk is full."); });
    await act(async () => {
      fireEvent.pointerDown(itemEl("t2"), { clientX: 100, clientY: 100, button: 0, pointerId: 1 });
      fireEvent.pointerMove(canvas(), { clientX: 160, clientY: 150, pointerId: 1 });
      fireEvent.pointerUp(canvas(), { pointerId: 1 });
    });
    await screen.findByText(/Disk is full/);
    await waitFor(() => expect(itemEl("t2").style.left).toBe("40px"));
  });
});
