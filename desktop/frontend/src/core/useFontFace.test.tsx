import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

let responder: (id: string) => Promise<{ dataUri: string }>;
const fetched: string[] = [];
vi.mock("./client", () => ({ callCore: vi.fn(async (_m: string, p: { id: string }) => { fetched.push(p.id); return responder(p.id); }) }));

const added: any[] = [];
const deleted: any[] = [];
class FakeFontFace { family: string; source: string; constructor(family: string, source: string) { this.family = family; this.source = source; } async load() { return this; } }
(globalThis as any).FontFace = FakeFontFace;
Object.defineProperty(document, "fonts", { value: { add: (f: any) => added.push(f), delete: (f: any) => deleted.push(f) }, configurable: true });

import { useFontFace, MAX_LOADED_FACES, __resetFontFaceCacheForTests } from "./useFontFace";

beforeEach(() => {
  fetched.length = 0; added.length = 0; deleted.length = 0;
  __resetFontFaceCacheForTests();
  responder = async (id) => ({ dataUri: `data:font/ttf;base64,${id}` });
});

describe("useFontFace", () => {
  it("gives nothing for no font", () => {
    const { result } = renderHook(() => useFontFace(null));
    expect(result.current).toEqual({ fontFamily: null, loading: false, failed: false });
  });

  it("loads a font's bytes, registers it, and returns its family name", async () => {
    const { result } = renderHook(() => useFontFace("roboto-1"));
    await waitFor(() => expect(result.current.fontFamily).toBe("tyleax-font-roboto1"));
    expect(fetched).toEqual(["roboto-1"]);
    expect(added.length).toBe(1);
    expect(added[0].source).toContain("data:font/ttf");
    expect(result.current.loading).toBe(false);
    expect(result.current.failed).toBe(false);
  });

  it("fetches a font once even when several previews ask for it at the same time, or later", async () => {
    const a = renderHook(() => useFontFace("lato"));
    const b = renderHook(() => useFontFace("lato"));
    await waitFor(() => expect(a.result.current.fontFamily).not.toBeNull());
    await waitFor(() => expect(b.result.current.fontFamily).not.toBeNull());
    const c = renderHook(() => useFontFace("lato"));
    expect(c.result.current.fontFamily).toBe("tyleax-font-lato");                    // already there: instantly, no loading flash
    expect(fetched).toEqual(["lato"]);
    expect(added.length).toBe(1);
  });

  it("follows the font when the id changes", async () => {
    const { result, rerender } = renderHook(({ id }) => useFontFace(id), { initialProps: { id: "a" as string | null } });
    await waitFor(() => expect(result.current.fontFamily).toBe("tyleax-font-a"));
    rerender({ id: "b" });
    await waitFor(() => expect(result.current.fontFamily).toBe("tyleax-font-b"));
    rerender({ id: null });
    await waitFor(() => expect(result.current.fontFamily).toBeNull());
  });

  it("while the next font is loading, the previous font's name is not shown for it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    responder = async (id) => { if (id === "b") await gate; return { dataUri: `data:font/ttf;base64,${id}` }; };
    const { result, rerender } = renderHook(({ id }) => useFontFace(id), { initialProps: { id: "a" } });
    await waitFor(() => expect(result.current.fontFamily).toBe("tyleax-font-a"));
    rerender({ id: "b" });
    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(result.current.fontFamily).toBeNull();                                    // not "tyleax-font-a" under font b
    release();
    await waitFor(() => expect(result.current.fontFamily).toBe("tyleax-font-b"));
  });

  it("a font that fails to load says so (failed), rather than silently showing a fallback font as if it were the real one", async () => {
    responder = async () => { throw new Error("core busy"); };
    const { result } = renderHook(() => useFontFace("broken"));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.fontFamily).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("a failure is NOT remembered for the whole session: asking again tries again, and succeeds once the core can answer", async () => {
    let fail = true;
    responder = async (id) => { if (fail) throw new Error("core still starting"); return { dataUri: `data:font/ttf;base64,${id}` }; };
    const first = renderHook(() => useFontFace("late"));
    await waitFor(() => expect(first.result.current.failed).toBe(true));
    first.unmount();

    fail = false;
    const second = renderHook(() => useFontFace("late"));
    await waitFor(() => expect(second.result.current.fontFamily).toBe("tyleax-font-late"));
    expect(second.result.current.failed).toBe(false);
    expect(fetched).toEqual(["late", "late"]);
  });

  it("keeps memory bounded: the least recently used fonts are released once too many are loaded", async () => {
    for (let i = 0; i < MAX_LOADED_FACES + 5; i++) {
      const { result, unmount } = renderHook(() => useFontFace(`f${i}`));
      await waitFor(() => expect(result.current.fontFamily).not.toBeNull());
      unmount();
    }
    expect(deleted.length).toBe(5);
    expect(deleted.map((f) => f.family)).toEqual(["tyleax-font-f0", "tyleax-font-f1", "tyleax-font-f2", "tyleax-font-f3", "tyleax-font-f4"]);
  });

  it("a font used again recently is kept, and a released one simply loads again when needed", async () => {
    const load = async (id: string) => {
      const h = renderHook(() => useFontFace(id));
      await waitFor(() => expect(h.result.current.fontFamily).not.toBeNull());
      h.unmount();
    };
    await load("keep-me");
    for (let i = 0; i < MAX_LOADED_FACES - 1; i++) await load(`f${i}`);
    await load("keep-me");                                                           // used again → now the most recent
    await load("one-more");                                                          // pushes the oldest (f0) out, not keep-me
    expect(deleted.map((f) => f.family)).toEqual(["tyleax-font-f0"]);
    fetched.length = 0;
    await load("f0");                                                                // released earlier: fetched again on demand
    expect(fetched).toEqual(["f0"]);
    await load("keep-me");
    expect(fetched).toEqual(["f0"]);                                                 // keep-me was never released
  });
});
