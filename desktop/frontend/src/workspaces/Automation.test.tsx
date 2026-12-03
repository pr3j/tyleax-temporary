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

import { Automation } from "./Automation";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

const action = (type: string) => ({ id: `a-${type}`, position: 0, type, config: {} });
const wf = (id: string, name: string, over: any = {}) => ({
  id, name, description: null, triggerType: "manual", triggerConfig: {}, conditionTree: null, actions: [action("library.scan")], enabled: true, createdAt: "", updatedAt: "", ...over,
});
const run = (id: string, over: any = {}) => ({ id, workflowId: "w1", status: "complete", triggerSource: "manual", startedAt: "2026-01-01T10:00:00Z", finishedAt: null, error: null, ...over });
const step = (id: string, label: string, over: any = {}) => ({ id, runId: "r1", stepIndex: 1, type: "action", label, status: "complete", entityId: null, output: null, error: null, ...over });
const plugin = (slug: string, over: any = {}) => ({ id: slug, slug, name: `Plugin ${slug}`, version: "1.0", author: null, description: null, permissionsRequested: ["database.read", "database.write"], permissionsGranted: [], enabled: true, loadError: null, installedAt: "", ...over });

let workflows: any[]; let runsByWorkflow: Record<string, any[]>; let stepsByRun: Record<string, any[]>;
let schedules: any[]; let plugins: any[]; let nextId: number;

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    switch (method) {
      case "workflow.list": return { workflows };
      case "workflow.create": { const w = wf(`w${nextId++}`, p.name, p); workflows = [...workflows, w]; return w; }
      case "workflow.update": workflows = workflows.map((w) => (w.id === p.id ? { ...w, ...p } : w)); return workflows.find((w) => w.id === p.id);
      case "workflow.delete": workflows = workflows.filter((w) => w.id !== p.id); return {};
      case "workflow.run": return {};
      case "workflow.getRuns": return { runs: runsByWorkflow[p.workflowId] ?? [] };
      case "workflow.getRunSteps": return { steps: stepsByRun[p.runId] ?? [] };
      case "schedule.list": return { schedules: schedules.filter((s) => s.workflowId === p.workflowId) };
      case "schedule.create": { const s = { id: `s${nextId++}`, workflowId: p.workflowId, scheduleType: p.scheduleType, config: p.config }; schedules = [...schedules, s]; return s; }
      case "schedule.delete": if (!schedules.some((s) => s.id === p.id)) throw new Err("Core call failed.", "Schedule not found."); schedules = schedules.filter((s) => s.id !== p.id); return {};
      case "automation.getTriggerTypes": return { triggerTypes: ["manual", "scheduled", "job.completed"] };
      case "automation.getActionTypes": return { actionTypes: ["library.scan", "database.backup"], pluginActionTypes: ["acme.shout"] };
      case "plugin.list": return { plugins };
      case "plugin.discover": return {};
      case "plugin.setPermissions": plugins = plugins.map((x) => (x.slug === p.slug ? { ...x, permissionsGranted: p.permissions } : x)); return {};
      case "plugin.setEnabled": plugins = plugins.map((x) => (x.slug === p.slug ? { ...x, enabled: p.enabled } : x)); return {};
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const emit = async (name: string, payload: any = {}) => { await act(async () => { (handlers[name] ?? []).forEach((f) => f(payload)); }); };
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const gate = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  workflows = [wf("w1", "Tag new imports"), wf("w2", "Nightly backup", { triggerType: "scheduled", actions: [action("database.backup")] })];
  runsByWorkflow = { w1: [run("r1"), run("r2", { status: "failed", error: "boom" })], w2: [run("r3", { workflowId: "w2" })] };
  stepsByRun = { r1: [step("s1", "Scan Library")], r2: [step("s2", "Back Up Database", { runId: "r2" })] };
  schedules = []; plugins = [plugin("acme")]; nextId = 100; responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

async function openWorkflows() { render(<Automation />); await screen.findByText("Tag new imports"); }
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
const within = (el: HTMLElement) => ({ get: (t: string | RegExp) => Array.from(el.querySelectorAll("*")).find((n) => n.children.length === 0 && (typeof t === "string" ? n.textContent === t : t.test(n.textContent ?? ""))) as HTMLElement });

/* ───────────────────────────── Workflows panel ─────────────────────────── */

describe("Automation - workflows list", () => {
  it("lists workflows with their trigger and number of actions", async () => {
    await openWorkflows();
    expect(row("Tag new imports").textContent).toMatch(/1 action(?!s)/);
    expect(screen.getByText("Nightly backup")).toBeTruthy();
  });

  it("the Enabled box sends the complete workflow with enabled flipped; a failure is shown", async () => {
    await openWorkflows();
    await click(row("Tag new imports").querySelector("input[type=checkbox]")!);
    await waitFor(() => expect(named("workflow.update")[0].params).toMatchObject({ id: "w1", name: "Tag new imports", triggerType: "manual", enabled: false, actions: [{ type: "library.scan", config: {} }] }));
    responder = backend((m) => { if (m === "workflow.update") throw new Err("Core call failed.", "Workflow is locked."); });
    await click(row("Nightly backup").querySelector("input[type=checkbox]")!);
    await screen.findByText(/Workflow is locked/);
  });

  it("opening a workflow shows ITS runs - never the previous workflow's while loading, or if loading fails", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "workflow.getRuns" && p.workflowId === "w2" ? g.p.then(() => inner(m, p)) : inner(m, p));
    await openWorkflows();
    await click(within(row("Tag new imports")).get("Tag new imports")!.closest("button")!);
    await screen.findByText(/manual$/i, undefined).catch(() => undefined);
    await waitFor(() => expect(row("Tag new imports").textContent).toMatch(/failed/));
    await click(row("Nightly backup").querySelector("button")!);
    expect(row("Nightly backup").textContent).not.toMatch(/failed/);                // w1's runs are not shown under w2
    await act(async () => { g.release(); await Promise.resolve(); });
    await waitFor(() => expect(row("Nightly backup").textContent).toMatch(/complete/));

    responder = backend((m, p) => { if (m === "workflow.getRuns" && p.workflowId === "w1") throw new Err("Core call failed.", "Run log is unreadable."); });
    await click(row("Tag new imports").querySelector("button")!);
    await screen.findByText(/Run log is unreadable/);
    expect(row("Tag new imports").textContent).not.toMatch(/complete/);             // w2's runs are not shown under w1
  });

  it("a slow answer for the workflow you LEFT never lands under the one you opened next", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "workflow.getRuns" && p.workflowId === "w1" ? g.p.then(() => inner(m, p)) : inner(m, p));
    await openWorkflows();
    await click(row("Tag new imports").querySelector("button")!);        // w1's runs are stuck at the gate
    await click(row("Nightly backup").querySelector("button")!);
    await waitFor(() => expect(row("Nightly backup").textContent).toMatch(/complete/));
    await act(async () => { g.release(); await Promise.resolve(); });
    await sleep(50);
    expect(row("Nightly backup").textContent).toMatch(/complete/);
    expect(row("Nightly backup").textContent).not.toMatch(/failed/);     // w1 had a failed run; it must not appear here
  });

  it("opening a run shows its steps - and not the previous run's steps while loading", async () => {
    await openWorkflows();
    await click(row("Tag new imports").querySelector("button")!);
    const runButtons = async () => Array.from(row("Tag new imports").querySelectorAll("ul li button"));
    await waitFor(async () => expect((await runButtons()).length).toBe(2));
    await click((await runButtons())[0]);
    await screen.findByText(/Scan Library/);
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "workflow.getRunSteps" && p.runId === "r2" ? g.p.then(() => inner(m, p)) : inner(m, p));
    await click((await runButtons())[1]);
    expect(screen.queryByText(/Scan Library/)).toBeNull();                          // r1's steps are gone while r2 loads
    await act(async () => { g.release(); await Promise.resolve(); });
    await screen.findByText(/Back Up Database/);
    expect(screen.getByText("boom")).toBeTruthy();
  });

  it("'Run now' runs it and refreshes the open run list; a failure is shown", async () => {
    await openWorkflows();
    await click(row("Tag new imports").querySelector("button")!);
    await waitFor(() => expect(named("workflow.getRuns").length).toBe(1));
    await click(within(row("Tag new imports")).get("")!.ownerDocument.querySelectorAll("[aria-label='Run now']")[0]);
    await waitFor(() => expect(named("workflow.run")[0].params).toEqual({ id: "w1" }));
    await waitFor(() => expect(named("workflow.getRuns").length).toBe(2));
    responder = backend((m) => { if (m === "workflow.run") throw new Err("Core call failed.", "Workflow has no actions."); });
    await click(document.querySelectorAll("[aria-label='Run now']")[1]);
    await screen.findByText(/Workflow has no actions/);
  });

  it("deleting asks first; a failure is shown and the workflow stays", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await openWorkflows();
    await click(document.querySelectorAll("[aria-label='Delete']")[0]);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("workflow.delete").length).toBe(0);
    confirm.mockReturnValue(true);
    responder = backend((m) => { if (m === "workflow.delete") throw new Err("Core call failed.", "Workflow is running."); });
    await click(document.querySelectorAll("[aria-label='Delete']")[0]);
    await screen.findByText(/Workflow is running/);
    expect(screen.getByText("Tag new imports")).toBeTruthy();
  });

  it("when a job finishes, the list AND the open workflow's runs are refreshed", async () => {
    await openWorkflows();
    await click(row("Tag new imports").querySelector("button")!);
    await waitFor(() => expect(named("workflow.getRuns").length).toBe(1));
    runsByWorkflow.w1 = [run("r9", { status: "running" }), ...runsByWorkflow.w1];
    await emit("job.completed");
    await waitFor(() => expect(named("workflow.list").length).toBe(2));
    await waitFor(() => expect(named("workflow.getRuns").length).toBe(2));
    await waitFor(() => expect(row("Tag new imports").textContent).toMatch(/running/));
  });

  it("a workflow list that cannot be loaded is shown, even with nothing to list", async () => {
    workflows = [];
    responder = backend((m) => { if (m === "workflow.list") throw new Error("The core process is not running."); });
    render(<Automation />);
    await screen.findByText(/The core process is not running/);
  });
});

/* ───────────────────────────── Workflow builder ────────────────────────── */

const field = (label: string) => screen.getByText(label).parentElement!.querySelector("input,select,textarea") as HTMLInputElement & HTMLSelectElement;
const saveButton = () => screen.getByRole("button", { name: /^Save$|Saving/ }) as HTMLButtonElement;
async function newWorkflow() {
  await openWorkflows();
  await click(screen.getByRole("button", { name: /New Workflow/ }));
  await screen.findByText("New workflow");
  await waitFor(() => expect(field("Trigger").options.length).toBeGreaterThan(0));
}
async function addAction(label: string) { await change(screen.getByDisplayValue("Add an action…"), label); }

describe("Automation - workflow builder", () => {
  it("builds and saves a workflow, then closes and refreshes the list", async () => {
    await newWorkflow();
    await change(screen.getByPlaceholderText("e.g. Auto-tag new imports"), "Back up weekly");
    await addAction("database.backup");
    await click(saveButton());
    await waitFor(() => expect(named("workflow.create")[0].params).toEqual({
      name: "Back up weekly", description: null, triggerType: "manual", triggerConfig: {}, conditionTree: null, enabled: true,
      actions: [{ type: "database.backup", config: {} }],
    }));
    await waitFor(() => expect(screen.queryByText("New workflow")).toBeNull());
    await screen.findByText("Back up weekly");
  });

  it("asks for a name and at least one action before saving", async () => {
    await newWorkflow();
    await click(saveButton());
    await screen.findByText("Give the workflow a name.");
    await change(screen.getByPlaceholderText("e.g. Auto-tag new imports"), "X");
    await click(saveButton());
    await screen.findByText("Add at least one action.");
    expect(named("workflow.create").length).toBe(0);
  });

  it("if the trigger and action lists cannot be loaded, it says so (instead of an empty form)", async () => {
    responder = backend((m) => { if (m === "automation.getTriggerTypes") throw new Err("Core call failed.", "Automation engine is not ready."); });
    await openWorkflows();
    await click(screen.getByRole("button", { name: /New Workflow/ }));
    await screen.findByText(/Automation engine is not ready/);
  });

  it("a new workflow whose SCHEDULE fails to save is not created a second time when you press Save again", async () => {
    let failSchedule = true;
    responder = backend((m) => { if (m === "schedule.create" && failSchedule) throw new Err("Core call failed.", "Invalid time zone."); });
    await newWorkflow();
    await change(screen.getByPlaceholderText("e.g. Auto-tag new imports"), "Nightly job");
    await change(field("Trigger"), "scheduled");
    await addAction("library.scan");
    await click(saveButton());
    await screen.findByText(/Invalid time zone/);
    expect(named("workflow.create").length).toBe(1);

    failSchedule = false;
    await click(saveButton());
    await waitFor(() => expect(screen.queryByText("New workflow")).toBeNull());
    expect(named("workflow.create").length).toBe(1);                                // still ONE workflow…
    expect(named("workflow.update").length).toBe(1);                                // …updated the second time
    expect(workflows.filter((w) => w.name === "Nightly job").length).toBe(1);
    expect(schedules.length).toBe(1);
  });

  it("editing a scheduled workflow replaces its schedule - exactly one schedule is left", async () => {
    schedules = [{ id: "s1", workflowId: "w2", scheduleType: "daily", config: { hour: 3, minute: 0, timezone: "UTC" } }];
    await openWorkflows();
    await click(document.querySelectorAll("[aria-label='Edit']")[1]);
    await screen.findByText("Edit workflow");
    await waitFor(() => expect(field("Schedule").value).toBe("daily"));
    await click(saveButton());
    await waitFor(() => expect(screen.queryByText("Edit workflow")).toBeNull());
    expect(named("schedule.delete")[0].params).toEqual({ id: "s1" });
    expect(schedules.length).toBe(1);
    expect(schedules[0].config).toMatchObject({ hour: 3, minute: 0 });              // the loaded values, not defaults
  });

  it("Save is switched off until the existing schedule has loaded, so it can never add a SECOND schedule", async () => {
    schedules = [{ id: "s1", workflowId: "w2", scheduleType: "daily", config: { hour: 3, minute: 0, timezone: "UTC" } }];
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "schedule.list" ? g.p.then(() => inner(m, p)) : inner(m, p));
    await openWorkflows();
    await click(document.querySelectorAll("[aria-label='Edit']")[1]);
    await screen.findByText("Edit workflow");
    expect(saveButton().disabled).toBe(true);
    await act(async () => { g.release(); await Promise.resolve(); });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
  });

  it("if the existing schedule cannot be loaded, it says so and does not allow a save that would duplicate it", async () => {
    schedules = [{ id: "s1", workflowId: "w2", scheduleType: "daily", config: { hour: 3 } }];
    responder = backend((m) => { if (m === "schedule.list") throw new Err("Core call failed.", "Schedules are unavailable."); });
    await openWorkflows();
    await click(document.querySelectorAll("[aria-label='Edit']")[1]);
    await screen.findByText(/Schedules are unavailable/);
    expect(saveButton().disabled).toBe(true);
  });

  it("an edited workflow whose old schedule was removed but new one failed can be saved again without a 'not found' error", async () => {
    schedules = [{ id: "s1", workflowId: "w2", scheduleType: "daily", config: { hour: 3, minute: 0, timezone: "UTC" } }];
    let fail = true;
    responder = backend((m) => { if (m === "schedule.create" && fail) throw new Err("Core call failed.", "Scheduler is busy."); });
    await openWorkflows();
    await click(document.querySelectorAll("[aria-label='Edit']")[1]);
    await waitFor(() => expect(field("Schedule").value).toBe("daily"));
    await click(saveButton());
    await screen.findByText(/Scheduler is busy/);
    fail = false;
    await click(saveButton());
    await waitFor(() => expect(screen.queryByText("Edit workflow")).toBeNull());
    expect(named("schedule.delete").length).toBe(1);                                // the old one was deleted only once
    expect(schedules.length).toBe(1);
  });

  it("a one-time schedule needs a date and time", async () => {
    await newWorkflow();
    await change(screen.getByPlaceholderText("e.g. Auto-tag new imports"), "Once");
    await change(field("Trigger"), "scheduled");
    await change(field("Schedule"), "specific_date");
    await addAction("library.scan");
    await click(saveButton());
    await screen.findByText("Pick a date and time for this schedule.");
    expect(named("workflow.create").length).toBe(0);
  });

  it("params that are not valid JSON are flagged instead of being silently dropped", async () => {
    await newWorkflow();
    await addAction("__plugin__:acme.shout");
    const params = screen.getByText(/Params \(JSON/).parentElement!.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { fireEvent.change(params, { target: { value: '{"volume": ' } }); fireEvent.blur(params); });
    await screen.findByText(/Not valid JSON/);
    await act(async () => { fireEvent.change(params, { target: { value: '{"volume": 11}' } }); fireEvent.blur(params); });
    await waitFor(() => expect(screen.queryByText(/Not valid JSON/)).toBeNull());
    await change(screen.getByPlaceholderText("e.g. Auto-tag new imports"), "Loud");
    await click(saveButton());
    await waitFor(() => expect(named("workflow.create")[0].params.actions).toEqual([{ type: "plugin.run", config: { pluginSlug: "acme", action: "shout", params: { volume: 11 } } }]));
  });
});

/* ───────────────────────────── Plugins ─────────────────────────────────── */

async function openPlugins() {
  render(<Automation />);
  await click(screen.getByRole("tab", { name: /Plugins/ }));
  await screen.findByText("Plugin acme");
}
const perm = (text: string) => screen.getByText(text).querySelector("input") as HTMLInputElement;

describe("Automation - plugins", () => {
  it("granting and withdrawing a permission sends the complete new list", async () => {
    await openPlugins();
    await click(perm("Read data from your library"));
    await waitFor(() => expect(named("plugin.setPermissions")[0].params).toEqual({ slug: "acme", permissions: ["database.read"] }));
    await waitFor(() => expect(perm("Read data from your library").checked).toBe(true));
    await click(perm("Modify data in your library"));
    await waitFor(() => expect(named("plugin.setPermissions")[1].params.permissions).toEqual(["database.read", "database.write"]));
    await click(perm("Read data from your library"));
    await waitFor(() => expect(named("plugin.setPermissions")[2].params.permissions).toEqual(["database.write"]));
  });

  it("two quick clicks cannot make the second permission change overwrite the first (the box is locked while a change is saving)", async () => {
    const g = gate();
    const inner = backend();
    responder = (m, p) => (m === "plugin.setPermissions" ? g.p.then(() => inner(m, p)) : inner(m, p));
    await openPlugins();
    await click(perm("Read data from your library"));
    expect(perm("Modify data in your library").disabled).toBe(true);
    expect(perm("Read data from your library").disabled).toBe(true);
    await click(perm("Modify data in your library"));
    await act(async () => { g.release(); await Promise.resolve(); });
    await waitFor(() => expect(perm("Modify data in your library").disabled).toBe(false));
    expect(named("plugin.setPermissions").length).toBe(1);
    expect(plugins[0].permissionsGranted).toEqual(["database.read"]);
  });

  it("a permission change the core refuses is shown with the reason, and the box stays as it was", async () => {
    responder = backend((m) => { if (m === "plugin.setPermissions") throw new Err("Core call failed.", "Permission is not declared by this plugin."); });
    await openPlugins();
    await click(perm("Modify data in your library"));
    await screen.findByText(/Permission is not declared by this plugin/);
    expect(perm("Modify data in your library").checked).toBe(false);
  });

  it("enable / disable works and a failure is shown", async () => {
    await openPlugins();
    await click(screen.getByText("Enabled").querySelector("input")!);
    await waitFor(() => expect(named("plugin.setEnabled")[0].params).toEqual({ slug: "acme", enabled: false }));
    responder = backend((m) => { if (m === "plugin.setEnabled") throw new Error("plugin host is down"); });
    await click(screen.getByText("Enabled").querySelector("input")!);
    await screen.findByText(/plugin host is down/);
  });

  it("scanning for plugins shows a failure instead of just stopping", async () => {
    await openPlugins();
    responder = backend((m) => { if (m === "plugin.discover") throw new Err("Core call failed.", "The plugins folder is unreadable."); });
    await click(screen.getByText("Scan for plugins"));
    await screen.findByText(/The plugins folder is unreadable/);
    expect(screen.getByText("Scan for plugins")).toBeTruthy();                      // not stuck on 'Scanning…'
  });

  it("a plugin list that cannot be loaded is shown", async () => {
    responder = backend((m) => { if (m === "plugin.list") throw new Error("database is locked"); });
    render(<Automation />);
    await click(screen.getByRole("tab", { name: /Plugins/ }));
    await screen.findByText(/database is locked/);
  });

  it("with no plugins it explains where to put one", async () => {
    plugins = [];
    render(<Automation />);
    await click(screen.getByRole("tab", { name: /Plugins/ }));
    await screen.findByText("No plugins found");
    await sleep(10);
  });
});
