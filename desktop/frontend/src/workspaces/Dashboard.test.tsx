import { describe, it, expect, vi, beforeEach } from "vitest";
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
vi.mock("../core/useCoreConnection", () => ({
  useCoreConnection: () => ({ state: "connected", info: null, errorMessage: null, errorSuggestion: null, refresh: vi.fn() }),
}));
const startJob = vi.fn(async (..._a: any[]) => undefined);
let activeJobs: any[] = [];
vi.mock("../core/useJobs", () => ({ useJobs: () => ({ active: activeJobs, startJob }) }));
const select = vi.fn();
vi.mock("../core/SelectionContext", () => ({ useSelection: () => ({ selected: null, select }) }));
vi.mock("../components/ActivityFeed", () => ({ ActivityFeed: () => null }));

import { Dashboard } from "./Dashboard";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const LIB = { id: "lib-a", name: "Alpha", rootPath: "/fonts/a", libraryType: "personal", createdAt: "2026-01-01", lastScannedAt: null };
const PROJ = (id: string, name: string) => ({ id, name, description: null, status: "active", createdAt: "2026-01-01", updatedAt: "2026-01-01" });

let libraries: any[];
let projects: any[];

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, params: any) => {
    const r = extra?.(method, params); if (r !== undefined) return r;
    switch (method) {
      case "library.list": return { libraries };
      case "project.list": return { projects };
      case "library.create": libraries = [...libraries, { ...LIB, id: "lib-new", name: params.name, rootPath: params.rootPath, libraryType: params.libraryType }]; return {};
      case "project.create": projects = [...projects, PROJ("p-new", params.name)]; return {};
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  libraries = [LIB]; projects = [PROJ("p1", "Rebrand 2026"), PROJ("p2", "Poster set")];
  activeJobs = []; startJob.mockReset(); startJob.mockImplementation(async () => undefined); select.mockReset();
  responder = backend();
});

async function open() {
  render(<Dashboard />);
  await screen.findByText("Alpha");
  await screen.findByText("Rebrand 2026");
}
async function fillLibraryForm(name = "Client fonts", path = "D:\\Fonts") {
  await click(screen.getByText("Add library"));
  fireEvent.change(screen.getByPlaceholderText("My Type Library"), { target: { value: name } });
  fireEvent.change(screen.getByPlaceholderText(/Users\/you\/Fonts/), { target: { value: path } });
}

describe("Dashboard - lists and actions", () => {
  it("lists libraries and projects, and selecting one hands it to the Inspector", async () => {
    await open();
    await click(screen.getByText("Alpha"));
    expect(select).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0][0]).toMatchObject({ id: "lib-a" });
    await click(screen.getByText("Rebrand 2026"));
    expect(select.mock.calls[1][0]).toMatchObject({ id: "p1" });
  });

  it("filters projects as you type, and says so when nothing matches", async () => {
    await open();
    fireEvent.change(screen.getByPlaceholderText("Find a project…"), { target: { value: "poster" } });
    expect(screen.queryByText("Rebrand 2026")).toBeNull();
    expect(screen.getByText("Poster set")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Find a project…"), { target: { value: "zzz" } });
    expect(screen.getByText(/No projects match "zzz"/)).toBeTruthy();
  });

  it("creates a library with exactly what was typed, then shows it", async () => {
    await open();
    await fillLibraryForm();
    await click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(named("library.create").length).toBe(1));
    expect(named("library.create")[0].params).toEqual({ name: "Client fonts", rootPath: "D:\\Fonts", libraryType: "personal" });
    await screen.findByText("Client fonts");
  });

  it("creates a project and shows it", async () => {
    await open();
    await click(screen.getByText("New project"));
    fireEvent.change(screen.getByPlaceholderText("Rebrand 2026"), { target: { value: "Logo suite" } });
    await click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText("Logo suite");
    expect(named("project.create")[0].params).toEqual({ name: "Logo suite" });
  });

  it("refreshes when another part of the app creates a library", async () => {
    await open();
    libraries = [LIB, { ...LIB, id: "lib-x", name: "Elsewhere" }];
    await act(async () => { handlers["library.created"].forEach((f) => f({})); });
    await screen.findByText("Elsewhere");
  });

  it("exports a project and reports where it went and how many items", async () => {
    responder = backend((m) => m === "project.export" ? { path: "D:\\Exports\\Rebrand", counts: { fonts: 4, moodboards: 2 } } : undefined);
    await open();
    await click(screen.getAllByTitle(/Export everything this project owns/)[0]);
    const banner = await screen.findByText(/Exported "Rebrand 2026"/);
    expect(banner.textContent).toMatch(/D:\\Exports\\Rebrand \(6 items\)/);
    expect(named("project.export")[0].params).toEqual({ id: "p1" });
  });

  it("Verify libraries starts the verify job", async () => {
    await open();
    await click(screen.getByText("Verify libraries"));
    expect(startJob).toHaveBeenCalledWith("library.verify");
  });
});

describe("Dashboard - when something goes wrong, the person is told why", () => {
  it("shows the core's specific reason, not just its generic headline", async () => {
    responder = backend((m) => { if (m === "library.create") throw new Err("Core call failed.", 'That folder does not exist: "D:\\Fonts".', "Check the path."); });
    await open();
    await fillLibraryForm();
    await click(screen.getByRole("button", { name: "Add" }));
    const alert = await screen.findByText(/Core call failed/);
    expect(alert.textContent).toMatch(/That folder does not exist/);
    expect(alert.textContent).toMatch(/Check the path/);
  });

  it("shows an error that is NOT a core error instead of swallowing it silently (library.create)", async () => {
    responder = backend((m) => { if (m === "library.create") throw new Error("The core process is not running."); });
    await open();
    await fillLibraryForm();
    await click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText(/The core process is not running/);
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();  // form is still there, not stuck on "Adding…"
  });

  it("shows a failed project creation (non-core error too)", async () => {
    responder = backend((m) => { if (m === "project.create") throw new Error("disk full"); });
    await open();
    await click(screen.getByText("New project"));
    fireEvent.change(screen.getByPlaceholderText("Rebrand 2026"), { target: { value: "X" } });
    await click(screen.getByRole("button", { name: "Add" }));
    await screen.findByText(/disk full/);
  });

  it("shows a failed export (non-core error too) and re-enables the button", async () => {
    responder = backend((m) => { if (m === "project.export") throw new Error("destination is read-only"); });
    await open();
    const btn = screen.getAllByTitle(/Export everything this project owns/)[0] as HTMLButtonElement;
    await click(btn);
    await screen.findByText(/destination is read-only/);
    expect(btn.disabled).toBe(false);
  });

  it("shows when the library list itself cannot be loaded", async () => {
    responder = backend((m) => { if (m === "library.list") throw new Error("database is locked"); });
    render(<Dashboard />);
    await screen.findByText(/database is locked/);
  });

  it("tells you when 'Verify libraries' could not even start (it used to be an unhandled rejection)", async () => {
    startJob.mockImplementation(async () => { throw new Err("Core call failed.", "The job queue is full."); });
    await open();
    await click(screen.getByText("Verify libraries"));
    await screen.findByText(/The job queue is full/);
  });
});

describe("Dashboard - wording that matches the app as it is today", () => {
  it("does not claim scanning is a future feature (it exists: Font Manager)", async () => {
    libraries = [];
    render(<Dashboard />);
    const empty = await screen.findByText(/No libraries registered yet/);
    expect(empty.textContent).not.toMatch(/Stage \d/);
    expect(empty.textContent).toMatch(/Font Manager/);
  });

  it("has no development-stage wording in the header", async () => {
    await open();
    expect(document.body.textContent).not.toMatch(/Stage \d/);
  });

  it("does not say 'File Explorer' (this app runs on macOS and Linux too)", async () => {
    await open();
    const tip = screen.getAllByTitle(/Export everything this project owns/)[0].getAttribute("title")!;
    expect(tip).not.toMatch(/File Explorer/);
  });
});

describe("Dashboard - rename and delete libraries and projects", () => {
  function managingBackend(extra?: (m: string, p: any) => any) {
    return backend((m, p) => {
      const r = extra?.(m, p); if (r !== undefined) return r;
      if (m === "library.update") {
        libraries = libraries.map((l) => (l.id === p.id ? { ...l, name: p.name, libraryType: p.libraryType } : l));
        return { library: libraries.find((l) => l.id === p.id) };
      }
      if (m === "library.delete") {
        libraries = libraries.filter((l) => l.id !== p.id);
        return { id: p.id };
      }
      if (m === "project.update") {
        projects = projects.map((x) => (x.id === p.id ? { ...x, name: p.name, description: p.description, status: p.status } : x));
        return { project: projects.find((x) => x.id === p.id) };
      }
      if (m === "project.delete") {
        projects = projects.filter((x) => x.id !== p.id);
        return { id: p.id };
      }
      return undefined;
    });
  }

  it("renames a library (the folder path stays read-only)", async () => {
    responder = managingBackend();
    await open();
    await click(screen.getByTitle("Rename Alpha"));
    fireEvent.change(screen.getByLabelText("Library name"), { target: { value: "Beta" } });
    await click(screen.getByText("Save"));
    await waitFor(() => expect(named("library.update").length).toBe(1));
    expect(named("library.update")[0].params).toEqual({ id: "lib-a", name: "Beta", libraryType: "personal" });
    await screen.findByText("Beta");
  });

  it("deletes a library after confirming, and says the files stay on disk", async () => {
    responder = managingBackend();
    await open();
    await click(screen.getByTitle("Delete Alpha"));
    await screen.findByText(/your font files stay on disk/);
    await click(screen.getByText("Delete"));
    await waitFor(() => expect(named("library.delete")[0].params).toEqual({ id: "lib-a" }));
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("a failed delete still refreshes the list, so a committed write cannot leave a ghost row", async () => {
    responder = managingBackend((m) => {
      if (m === "library.delete") throw new Err("Core call failed.", "The event pipe broke.", "Try again.");
      return undefined;
    });
    await open();
    const listsBefore = named("library.list").length;
    await click(screen.getByTitle("Delete Alpha"));
    await click(screen.getByText("Delete"));
    await screen.findByText(/The event pipe broke/);
    // The list was reconciled anyway: whatever is really in the core is shown.
    await waitFor(() => expect(named("library.list").length).toBeGreaterThan(listsBefore));
  });

  it("renames a project with description and status", async () => {
    responder = managingBackend();
    await open();
    await click(screen.getByTitle("Rename or edit Rebrand 2026"));
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Rebrand 2027" } });
    fireEvent.change(screen.getByLabelText("Project description"), { target: { value: "Next year" } });
    fireEvent.change(screen.getByLabelText("Project status"), { target: { value: "archived" } });
    await click(screen.getByText("Save"));
    await waitFor(() => expect(named("project.update").length).toBe(1));
    expect(named("project.update")[0].params).toEqual({
      id: "p1", name: "Rebrand 2027", description: "Next year", status: "archived",
    });
    await screen.findByText("Rebrand 2027");
  });

  it("deletes a project after confirming", async () => {
    responder = managingBackend();
    await open();
    await click(screen.getByTitle("Delete Rebrand 2026"));
    await click(screen.getByText("Delete"));
    await waitFor(() => expect(named("project.delete")[0].params).toEqual({ id: "p1" }));
    expect(screen.queryByText("Rebrand 2026")).toBeNull();
  });

  it("offers every library in the Font Manager with one click", async () => {
    await open();
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).type);
    window.addEventListener("tyleax:open-workspace", listener);
    try {
      await click(screen.getByTitle("Show Alpha in the Font Manager"));
      expect(seen).toContain("tyleax:open-workspace");
    } finally {
      window.removeEventListener("tyleax:open-workspace", listener);
    }
  });

  it("offers every library in the Font Organizer with one click", async () => {
    await open();
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).type);
    window.addEventListener("tyleax:open-workspace", listener);
    try {
      await click(screen.getByTitle("Organize Alpha in the Font Organizer"));
      expect(seen).toContain("tyleax:open-workspace");
    } finally {
      window.removeEventListener("tyleax:open-workspace", listener);
    }
  });
});
