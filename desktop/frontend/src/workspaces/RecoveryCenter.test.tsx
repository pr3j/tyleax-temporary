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

import { RecoveryCenter } from "./RecoveryCenter";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const hist = (id: string, over: any = {}) => ({ id, operation: "MOVE", sourcePath: "C:\\Fonts\\Inbox\\Roboto.ttf", targetPath: "C:\\Fonts\\Sans\\Roboto.ttf", context: "organizer", timestamp: 1767225600, status: "COMMITTED", ...over });
const backup = (id: string, over: any = {}) => ({ id, filePath: `C:\\Backups\\${id}.db`, sizeBytes: 2048, appVersion: "1.0.0", dbSchemaVersion: "16", source: "manual", notes: null, createdAt: "2026-01-01T10:00:00Z", fileExists: true, ...over });
let history: any[]; let backups: any[]; let staged: any; let nextId: number;

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "timemachine.listHistory": return { history };
      case "timemachine.undo": history = history.map((h) => (h.id === p.id ? { ...h, status: "UNDONE" } : h)); return {};
      case "recovery.listBackups": return { backups };
      case "recovery.getStagedRestore": return { staged };
      case "recovery.createBackup": backups = [backup(`new${nextId++}`), ...backups]; return {};
      case "recovery.deleteBackup": backups = backups.filter((b) => b.id !== p.id); return {};
      case "recovery.stageRestore": staged = { backupId: p.id, backupPath: backups.find((b) => b.id === p.id)!.filePath, stagedAt: "now" }; return {};
      case "recovery.cancelStagedRestore": staged = null; return {};
      case "recovery.checkIntegrity": return { ok: true, issues: [] };
      case "recovery.getBackupSummary": return { summary: { fonts: { label: "Fonts", count: 120 }, comparisons: { label: "Comparisons", count: 4 }, _schemaVersion: 16 } };
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  history = [hist("h1"), hist("h2", { operation: "COPY" }), hist("h3", { status: "FAILED", sourcePath: "/Users/me/Fonts/Old.ttf", targetPath: "/Users/me/Fonts/New.ttf" })];
  backups = [backup("b1"), backup("b2", { source: "safety", fileExists: false, notes: "before restore" })];
  staged = null; nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

/* ───────────────────────────── Time Machine ────────────────────────────── */

async function openTimeMachine() { render(<RecoveryCenter />); await screen.findByText(/COPY ·/, undefined); }
const undoButtons = () => screen.getAllByRole("button", { name: /Undo/ });

describe("Recovery - Time Machine", () => {
  it("shows the file NAME for Windows and Unix paths alike (it used to show the whole path on Windows)", async () => {
    await openTimeMachine();
    expect(screen.getAllByText("Roboto.ttf").length).toBeGreaterThan(0);
    expect(screen.queryByText("C:\\Fonts\\Inbox\\Roboto.ttf")).toBeNull();
    expect(screen.getByText("Old.ttf")).toBeTruthy();
  });

  it("offers Undo only for a committed MOVE, and flags an operation lost in a crash", async () => {
    await openTimeMachine();
    expect(undoButtons().length).toBe(1);
    expect(screen.getByText("Lost during a crash")).toBeTruthy();
  });

  it("undo restores, names the file correctly on Windows, and refreshes the list", async () => {
    await openTimeMachine();
    await click(undoButtons()[0]);
    await waitFor(() => expect(named("timemachine.undo")[0].params).toEqual({ id: "h1" }));
    await screen.findByText("Restored Roboto.ttf to its original location.");
    await waitFor(() => expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull());
  });

  it("a failed undo is shown with the reason (non-core errors too) and the button comes back", async () => {
    responder = backend((m) => { if (m === "timemachine.undo") throw new Err("Core call failed.", "The file is no longer at its new location."); });
    await openTimeMachine();
    await click(undoButtons()[0]);
    await screen.findByText(/The file is no longer at its new location/);
    expect((undoButtons()[0] as HTMLButtonElement).disabled).toBe(false);
    responder = backend((m) => { if (m === "timemachine.undo") throw new Error("disk is read-only"); });
    await click(undoButtons()[0]);
    await screen.findByText(/disk is read-only/);
  });

  it("a history that cannot be loaded says so - it must not claim 'nothing has moved anything yet'", async () => {
    responder = backend((m) => { if (m === "timemachine.listHistory") throw new Err("Core call failed.", "The history log is unreadable."); });
    render(<RecoveryCenter />);
    await screen.findByText(/The history log is unreadable/);
    expect(screen.queryByText(/Nothing has moved anything yet/)).toBeNull();
  });

  it("with no history it says so, plainly", async () => {
    history = [];
    render(<RecoveryCenter />);
    await screen.findByText(/Nothing has moved anything yet/);
  });

  it("shows moves made by the Organizer after you come back to this screen (no restart needed)", async () => {
    const { rerender } = render(<RecoveryCenter active />);
    await screen.findByText(/COPY ·/);
    rerender(<RecoveryCenter active={false} />);
    history = [hist("h9", { sourcePath: "D:\\In\\Lato.ttf", targetPath: "D:\\Out\\Lato.ttf" }), ...history];
    rerender(<RecoveryCenter active />);
    await screen.findByText("Lato.ttf");
  });
});

/* ───────────────────────────── Disaster recovery ───────────────────────── */

async function openBackups() {
  render(<RecoveryCenter />);
  await click(screen.getByRole("tab", { name: /Disaster Recovery/ }));
  await screen.findByText("Backups");
}

describe("Recovery - backups", () => {
  it("lists backups with their source, size and a warning for a missing file", async () => {
    await openBackups();
    expect(screen.getByText("Manual")).toBeTruthy();
    expect(screen.getByText("Safety copy")).toBeTruthy();
    expect(screen.getByText("File missing")).toBeTruthy();
    expect(screen.getAllByText(/2.0 KB/).length).toBe(2);
  });

  it("with no backups it says how to make one", async () => {
    backups = [];
    await openBackups();
    await screen.findByText("No backups yet");
  });

  it("a backup list that cannot be loaded is shown, with a way to try again (it used to be a blank panel)", async () => {
    let fail = true;
    responder = backend((m) => { if (m === "recovery.listBackups" && fail) throw new Err("Core call failed.", "The backup folder is unreadable."); });
    render(<RecoveryCenter />);
    await click(screen.getByRole("tab", { name: /Disaster Recovery/ }));
    await screen.findByText(/The backup folder is unreadable/);
    fail = false;
    await click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Backups");
  });

  it("creates a backup and says so; a failure is shown with its reason (non-core errors too)", async () => {
    await openBackups();
    await click(screen.getByRole("button", { name: /Create Backup/ }));
    await screen.findByText("Backup created.");
    await waitFor(() => expect(screen.getAllByText("Manual").length).toBe(2));
    responder = backend((m) => { if (m === "recovery.createBackup") throw new Err("Core call failed.", "Not enough disk space."); });
    await click(screen.getByRole("button", { name: /Create Backup/ }));
    await screen.findByText(/Not enough disk space/);
    expect(screen.queryByText("Backup created.")).toBeNull();
    responder = backend((m) => { if (m === "recovery.createBackup") throw new Error("the core is busy"); });
    await click(screen.getByRole("button", { name: /Create Backup/ }));
    await screen.findByText(/the core is busy/);
  });

  it("deleting a backup asks first (inline, like restore); 'Never mind' deletes nothing", async () => {
    await openBackups();
    await click(screen.getAllByRole("button", { name: /Delete/ })[0]);
    expect(named("recovery.deleteBackup").length).toBe(0);                 // one click is not enough
    await screen.findByText("Delete this backup file for good?");
    await click(screen.getByRole("button", { name: "Never mind" }));
    expect(named("recovery.deleteBackup").length).toBe(0);
    await click(screen.getAllByRole("button", { name: /Delete/ })[0]);
    await click(screen.getByRole("button", { name: "Yes, delete" }));
    await waitFor(() => expect(named("recovery.deleteBackup")[0].params).toEqual({ id: "b1" }));
    await waitFor(() => expect(screen.getAllByText(/KB/).length).toBe(1));
  });

  it("a failed delete is shown and the backup stays", async () => {
    responder = backend((m) => { if (m === "recovery.deleteBackup") throw new Err("Core call failed.", "The file is in use."); });
    await openBackups();
    await click(screen.getAllByRole("button", { name: /Delete/ })[0]);
    await click(screen.getByRole("button", { name: "Yes, delete" }));
    await screen.findByText(/The file is in use/);
    expect(backups.length).toBe(2);
  });

  it("restore needs a second confirmation, stages it, and says it applies at the next start", async () => {
    await openBackups();
    await click(screen.getAllByRole("button", { name: /Restore/ })[0]);
    expect(named("recovery.stageRestore").length).toBe(0);
    await click(screen.getByRole("button", { name: "Yes, stage restore" }));
    await waitFor(() => expect(named("recovery.stageRestore")[0].params).toEqual({ id: "b1" }));
    await screen.findByText(/Restore staged - it will be applied the next time Tyleax starts/);
    await screen.findByText(/b1\.db will replace the current database/);          // the file name, even for a Windows path
    expect(document.body.textContent).not.toMatch(/C:\\Backups\\b1\.db will replace/);   // …not the whole path
  });

  it("a restore that cannot be staged is shown (non-core errors too); a missing file cannot be restored at all", async () => {
    responder = backend((m) => { if (m === "recovery.stageRestore") throw new Error("a restore is already staged"); });
    await openBackups();
    expect((screen.getAllByRole("button", { name: /Restore/ })[1] as HTMLButtonElement).disabled).toBe(true);
    await click(screen.getAllByRole("button", { name: /Restore/ })[0]);
    await click(screen.getByRole("button", { name: "Yes, stage restore" }));
    await screen.findByText(/a restore is already staged/);
  });

  it("a staged restore can be cancelled; a failure to cancel is shown", async () => {
    staged = { backupId: "b1", backupPath: "C:\\Backups\\b1.db", stagedAt: "now" };
    await openBackups();
    await screen.findByText(/b1\.db will replace the current database/);
    responder = backend((m) => { if (m === "recovery.cancelStagedRestore") throw new Err("Core call failed.", "The restore has already begun."); });
    await click(screen.getByRole("button", { name: /Cancel/ }));
    await screen.findByText(/The restore has already begun/);
    expect(screen.getByText(/Restore staged/)).toBeTruthy();
    responder = backend();
    await click(screen.getByRole("button", { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByText(/Restore staged/)).toBeNull());
  });

  it("the integrity check reports a clean database, problems, and failures", async () => {
    await openBackups();
    await click(screen.getByRole("button", { name: "Run check" }));
    await screen.findByText("No issues found.");
    responder = backend((m) => (m === "recovery.checkIntegrity" ? { ok: false, issues: ["page 3 is corrupt", "index missing"] } : undefined));
    await click(screen.getByRole("button", { name: "Run check" }));
    await screen.findByText("page 3 is corrupt; index missing");
    responder = backend((m) => { if (m === "recovery.checkIntegrity") throw new Error("database is locked"); });
    await click(screen.getByRole("button", { name: "Run check" }));
    await screen.findByText(/database is locked/);
    expect(screen.queryByText("No issues found.")).toBeNull();
    expect(screen.queryByText("page 3 is corrupt; index missing")).toBeNull();        // the previous result must not stay up beside a failed check
  });

  it("opening a backup shows what is inside; if that cannot be read it says so", async () => {
    await openBackups();
    await click(screen.getAllByText("Manual")[0].closest("button")!);
    await screen.findByText("Backup contains");
    expect(screen.getByText("120")).toBeTruthy();
    expect(named("recovery.getBackupSummary")[0].params).toEqual({ id: "b1" });

    responder = backend((m) => { if (m === "recovery.getBackupSummary") throw new Err("Core call failed.", "That backup file is damaged."); });
    await click(screen.getByText("Safety copy").closest("button")!);
    await screen.findByText(/That backup file is damaged/);
  });

  it("shows backups made elsewhere (an automation, a safety copy) when you come back to this screen", async () => {
    const { rerender } = render(<RecoveryCenter active />);
    await click(screen.getByRole("tab", { name: /Disaster Recovery/ }));
    await screen.findByText("Backups");
    rerender(<RecoveryCenter active={false} />);
    backups = [backup("auto1", { source: "automation" }), ...backups];
    rerender(<RecoveryCenter active />);
    await screen.findByText("Automation");
  });
});
