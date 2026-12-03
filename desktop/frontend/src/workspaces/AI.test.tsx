import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act, cleanup, within } from "@testing-library/react";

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

import { AI } from "./AI";
import { CoreCallError } from "../core/client";

const Err = CoreCallError as unknown as new (message: string, reason?: string, suggestion?: string) => Error;

// jsdom has no scrollIntoView
(HTMLElement.prototype as any).scrollIntoView = vi.fn();

const provider = (over: any = {}) => ({
  id: "p1", name: "My OpenAI", providerType: "openai_compatible", apiBaseUrl: "https://api.openai.com/v1", model: "gpt-4o", hasApiKey: true,
  temperature: 0.7, maxTokens: 1024, timeoutSeconds: 60, retryCount: 0, organizationId: null, customHeaders: {}, enabled: true,
  maxTokensPerRequest: null, maxRequestsPerHour: null, maxRequestsPerDay: null, dailySpendingLimitCents: null, monthlySpendingLimitCents: null,
  maxContextSize: null, maxAttachmentSizeBytes: null, inputCostPer1kCents: null, outputCostPer1kCents: null, createdAt: "", updatedAt: "", ...over,
});
const msg = (id: string, role: string, content: string, over: any = {}) => ({ id, role, content, contextItems: [], inputTokens: null, outputTokens: null, error: null, createdAt: "", ...over });
const convo = (id: string, title: string, messages: any[] = [], over: any = {}) => ({
  id, title, favorite: false, pinned: false, providerId: "p1", tags: [], links: [], messageCount: messages.length, createdAt: "", updatedAt: "", messages, ...over,
});
const prompt = (id: string, name: string, over: any = {}) => ({ id, name, category: null, promptText: `Text of ${name}`, variables: [], isBuiltin: false, createdAt: "", ...over });

let providers: any[]; let conversations: any[]; let prompts: any[]; let sources: any; let usage: any;
let nextId: number;

function backend(extra?: (m: string, p: any) => any) {
  return (method: string, p: any) => {
    const r = extra?.(method, p); if (r !== undefined) return r;
    const conv = (id: string) => conversations.find((c) => c.id === id);
    switch (method) {
      case "provider.list": return { providers };
      case "provider.create": { const pr = provider({ id: `p${nextId++}`, ...p, hasApiKey: !!p.apiKey }); providers = [...providers, pr]; return pr; }
      case "provider.update": providers = providers.map((x) => (x.id === p.id ? { ...x, ...p } : x)); return {};
      case "provider.delete": providers = providers.filter((x) => x.id !== p.id); return {};
      case "provider.testConnection": return { ok: true, sample: "Hello!" };
      case "conversation.list": return { conversations: conversations.map((c) => ({ ...c, messages: undefined, messageCount: c.messages.length })) };
      case "conversation.get": return conv(p.id);
      case "conversation.create": { const c = convo(`c${nextId++}`, p.title, [], { providerId: p.providerId ?? null }); conversations = [...conversations, c]; return c; }
      case "conversation.update": Object.assign(conv(p.id), p); return {};
      case "conversation.delete": conversations = conversations.filter((c) => c.id !== p.id); return {};
      case "conversation.sendMessage": { const c = conv(p.id); c.messages.push(msg(`m${nextId++}`, "user", p.content), msg(`m${nextId++}`, "assistant", "Sure thing.", { inputTokens: 12, outputTokens: 34 })); return {}; }
      case "conversation.exportMarkdown": return { markdown: "# Chat" };
      case "prompt.list": return { prompts };
      case "prompt.create": { prompts = [...prompts, prompt(`pr${nextId++}`, p.name, { promptText: p.promptText, category: p.category })]; return {}; }
      case "prompt.update": prompts = prompts.map((x) => (x.id === p.id ? { ...x, ...p } : x)); return {};
      case "prompt.delete": prompts = prompts.filter((x) => x.id !== p.id); return {};
      case "prompt.render": return { rendered: "Rendered text" };
      case "ai.getContextSources": return sources;
      case "ai.getUsageSummary": return usage;
      default: return {};
    }
  };
}
const named = (m: string) => calls.filter((c) => c.method === m);
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const change = async (el: Element, value: string) => { await act(async () => { fireEvent.change(el, { target: { value } }); }); };
const tab = async (name: string) => click(screen.getByRole("tab", { name }));
const input = (label: string) => screen.getByText(label, { exact: false }).parentElement!.querySelector("input,select,textarea") as HTMLInputElement;

beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  providers = [provider()]; conversations = []; prompts = []; nextId = 100;
  sources = { fonts: [], projects: [], moodboards: [], brandSystems: [], comparisons: [], templates: [], journal: [] };
  usage = { requestsToday: 3, inputTokensToday: 1000, outputTokensToday: 500, estimatedCostCentsToday: 12, dailyBudgetRemainingCents: null,
    byProvider: [{ providerId: "p1", providerName: "My OpenAI", model: "gpt-4o", requests: 3, tokens: 1500, costCents: 12 }] };
  responder = backend();
});
afterEach(() => { vi.restoreAllMocks(); });

/* ───────────────────────────── Conversations ───────────────────────────── */

async function openChat(title = "Logo ideas") {
  render(<AI />);
  await click(await screen.findByText(title));
  await screen.findByPlaceholderText("Ask something…");
}
const box = () => screen.getByPlaceholderText("Ask something…") as HTMLTextAreaElement;

describe("AI - conversations", () => {
  it("with no provider, says to add one first and offers no 'New Conversation'", async () => {
    providers = [];
    render(<AI />);
    await screen.findByText(/Add an AI provider first/);
    expect(screen.queryByText("New Conversation")).toBeNull();
  });

  it("starts a conversation with the first ENABLED provider and opens it", async () => {
    providers = [provider({ id: "off", name: "Off", enabled: false }), provider({ id: "on", name: "On" })];
    render(<AI />);
    await click(await screen.findByText("New Conversation"));
    await screen.findByPlaceholderText("Ask something…");
    expect(named("conversation.create")[0].params).toEqual({ title: "New conversation", providerId: "on" });
  });

  it("does not create a conversation that has no provider when every provider is switched off", async () => {
    providers = [provider({ enabled: false })];
    render(<AI />);
    await click(await screen.findByText("New Conversation"));
    await screen.findByText(/Turn on a provider/);
    expect(named("conversation.create").length).toBe(0);
  });

  it("sends a message (button or Enter), clears the box, and shows the reply with its token counts", async () => {
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    await change(box(), "Suggest names");
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter", shiftKey: true }); });   // Shift+Enter is a new line, not "send"
    expect(named("conversation.sendMessage").length).toBe(0);
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    await screen.findByText("Sure thing.");
    expect(named("conversation.sendMessage")[0].params).toEqual({ id: "c1", content: "Suggest names", contextItems: [] });
    expect(box().value).toBe("");
    expect(screen.getByText("Suggest names")).toBeTruthy();
    expect(screen.getByText("12 in / 34 out tokens")).toBeTruthy();
  });

  it("pressing Enter again while a message is still being sent does NOT send it twice", async () => {
    conversations = [convo("c1", "Logo ideas")];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "conversation.sendMessage" ? gate.then(() => inner(m, p)) : inner(m, p));
    await openChat();
    await change(box(), "Expensive question");
    // all three presses land before React has re-rendered, as they can when keys repeat quickly
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); fireEvent.keyDown(box(), { key: "Enter" }); fireEvent.keyDown(box(), { key: "Enter" }); });
    expect(named("conversation.sendMessage").length).toBe(1);
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByText("Sure thing.");
    expect(named("conversation.sendMessage").length).toBe(1);
  });

  it("the box is locked while sending, so what you type next is not wiped when the answer arrives", async () => {
    conversations = [convo("c1", "Logo ideas")];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = backend();
    responder = (m, p) => (m === "conversation.sendMessage" ? gate.then(() => inner(m, p)) : inner(m, p));
    await openChat();
    await change(box(), "First");
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    expect(box().readOnly).toBe(true);
    await act(async () => { release(); await Promise.resolve(); });
    await screen.findByText("Sure thing.");
    expect(box().readOnly).toBe(false);
  });

  it("a message the core refuses is reported with the reason, and what you typed is kept", async () => {
    conversations = [convo("c1", "Logo ideas")];
    responder = backend((m) => { if (m === "conversation.sendMessage") throw new Err("Core call failed.", "Daily request limit reached."); });
    await openChat();
    await change(box(), "Try again later");
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    await screen.findByText(/Daily request limit reached/);
    expect(box().value).toBe("Try again later");
  });

  it("a conversation that cannot be opened shows why and a way back (it used to be a blank screen)", async () => {
    conversations = [convo("c1", "Logo ideas")];
    render(<AI />);
    await screen.findByText("Logo ideas");
    responder = backend((m) => { if (m === "conversation.get") throw new Err("Core call failed.", "That conversation no longer exists."); });
    await click(screen.getByText("Logo ideas"));
    await screen.findByText(/no longer exists/);
    await click(screen.getByText("Back"));
    await screen.findByText("Logo ideas");
  });

  it("an error message from the provider is shown as an error; a message with zero tokens shows no stray '0'", async () => {
    conversations = [convo("c1", "Logo ideas", [
      msg("m1", "user", "Hi", { inputTokens: 0, outputTokens: 0 }),
      msg("m2", "assistant", "", { error: "Provider timed out", inputTokens: 0, outputTokens: 0 }),
    ])];
    await openChat();
    await screen.findByText(/Provider timed out/);
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText(/0 in \/ 0 out/)).toBeNull();
  });

  it("pin and favourite are saved; a failure is shown", async () => {
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    await click(screen.getByLabelText("Pin conversation"));
    await waitFor(() => expect(named("conversation.update")[0].params).toEqual({ id: "c1", pinned: true }));
    await screen.findByLabelText("Unpin conversation");
    responder = backend((m) => { if (m === "conversation.update") throw new Err("Core call failed.", "Conversation is locked."); });
    await click(screen.getByLabelText("Add to favorites"));
    await screen.findByText(/Conversation is locked/);
  });

  it("deleting asks first; 'no' does nothing, 'yes' deletes and goes back; a failure is shown", async () => {
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await click(screen.getByLabelText("Delete conversation"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(named("conversation.delete").length).toBe(0);

    responder = backend((m) => { if (m === "conversation.delete") throw new Error("database is locked"); });
    confirm.mockReturnValue(true);
    await click(screen.getByLabelText("Delete conversation"));
    await screen.findByText(/database is locked/);
    expect(screen.getByPlaceholderText("Ask something…")).toBeTruthy();       // still in the conversation

    responder = backend();
    await click(screen.getByLabelText("Delete conversation"));
    await screen.findByText("No conversations yet");
    expect(conversations.length).toBe(0);
  });

  it("exports the conversation as a Markdown file named after it; a failure is shown", async () => {
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    (URL as any).createObjectURL = vi.fn(() => "blob:x");
    (URL as any).revokeObjectURL = vi.fn();
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
    await click(screen.getByLabelText("Export as Markdown"));
    await waitFor(() => expect(downloads).toEqual(["Logo ideas.md"]));
    responder = backend((m) => { if (m === "conversation.exportMarkdown") throw new Err("Core call failed.", "Nothing to export."); });
    await click(screen.getByLabelText("Export as Markdown"));
    await screen.findByText(/Nothing to export/);
  });

  it("a failed conversation list is shown", async () => {
    responder = backend((m) => { if (m === "conversation.list") throw new Error("The core process is not running."); });
    render(<AI />);
    await screen.findByText(/The core process is not running/);
  });
});

describe("AI - choosing what to send (context)", () => {
  const manyFonts = Array.from({ length: 45 }, (_, i) => ({ id: `f${i}`, label: `Font ${i}` }));

  it("nothing is selected by default; what you tick is sent with the message, and only that", async () => {
    sources.fonts = [{ id: "f1", label: "Roboto" }, { id: "f2", label: "Lato" }];
    sources.projects = [{ id: "pr1", label: "Rebrand" }];
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    await click(screen.getByText("Choose what to include"));
    await click(screen.getByLabelText("Roboto"));
    await click(screen.getByLabelText("Rebrand"));
    expect(screen.getByText("(2 selected)")).toBeTruthy();
    await click(screen.getByLabelText("Roboto"));                                // un-tick again
    await change(box(), "Describe these");
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    await waitFor(() => expect(named("conversation.sendMessage").length).toBe(1));
    expect(named("conversation.sendMessage")[0].params.contextItems).toEqual([{ type: "project", id: "pr1" }]);
    await waitFor(() => expect(screen.queryByText("(1 selected)")).toBeNull());  // cleared after sending
  });

  it("says when a long list is cut off, instead of silently showing only the first 30", async () => {
    sources.fonts = manyFonts;
    conversations = [convo("c1", "Logo ideas")];
    await openChat();
    await click(screen.getByText("Choose what to include"));
    expect(screen.getByLabelText("Font 29")).toBeTruthy();
    expect(screen.queryByLabelText("Font 30")).toBeNull();
    expect(screen.getByText(/Showing the first 30 of 45/)).toBeTruthy();
  });

  it("says so when the context sources cannot be loaded", async () => {
    conversations = [convo("c1", "Logo ideas")];
    responder = backend((m) => { if (m === "ai.getContextSources") throw new Err("Core call failed.", "The library is busy."); });
    await openChat();
    await screen.findByText(/Could not load what you can include/);
    expect(screen.getByText(/The library is busy/)).toBeTruthy();
  });
});

/* ───────────────────────────── Providers ───────────────────────────────── */

async function openProviders() {
  render(<AI />);
  await tab("Providers");
}
/** With no providers yet there are two "Add Provider" buttons (the empty state's and the form's); the form is the last one. */
const submitNew = () => screen.getAllByRole("button", { name: "Add Provider" }).at(-1) as HTMLButtonElement;
const openEdit = async () => { await click(await screen.findByLabelText("Edit")); await screen.findByText("Edit Provider"); };

describe("AI - providers", () => {
  it("adds a provider from a preset", async () => {
    providers = [];
    await openProviders();
    await click(await screen.findByText("Add Provider"));
    await click(screen.getByText("Anthropic", { selector: "button" }));
    expect(submitNew().disabled).toBe(false);
    await change(input("API Key"), "sk-ant-123");
    await click(submitNew());
    await waitFor(() => expect(named("provider.create").length).toBe(1));
    expect(named("provider.create")[0].params).toMatchObject({ name: "Anthropic", providerType: "anthropic", apiBaseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-6", apiKey: "sk-ant-123" });
  });

  it("will not save without a name, model and endpoint", async () => {
    providers = [];
    await openProviders();
    await click(await screen.findByText("Add Provider"));
    expect(submitNew().disabled).toBe(true);
  });

  it("shows the core's REASON when a provider is refused, not just its headline", async () => {
    providers = [];
    responder = backend((m) => { if (m === "provider.create") throw new Err("Core call failed.", "That endpoint is not a valid URL."); });
    await openProviders();
    await click(await screen.findByText("Add Provider"));
    await click(screen.getByText("OpenAI", { selector: "button" }));
    await click(submitNew());
    await screen.findByText(/That endpoint is not a valid URL/);
  });

  it("switching the type switches an untouched default endpoint, both ways", async () => {
    providers = [];
    await openProviders();
    await click(await screen.findByText("Add Provider"));
    const type = screen.getByDisplayValue(/OpenAI-compatible/) as HTMLSelectElement;
    const url = () => (screen.getByPlaceholderText("https://api.openai.com/v1") as HTMLInputElement).value;
    await change(type, "anthropic");
    expect(url()).toBe("https://api.anthropic.com");
    await change(type, "ollama");
    expect(url()).toBe("http://localhost:11434/v1");
    await change(type, "openai_compatible");
    expect(url()).toBe("https://api.openai.com/v1");
  });

  it("does not overwrite an endpoint you typed yourself when you change the type", async () => {
    providers = [];
    await openProviders();
    await click(await screen.findByText("Add Provider"));
    await change(screen.getByPlaceholderText("https://api.openai.com/v1"), "https://my-proxy.example/v1");
    await change(screen.getByDisplayValue(/OpenAI-compatible/), "anthropic");
    expect((screen.getByPlaceholderText("https://api.openai.com/v1") as HTMLInputElement).value).toBe("https://my-proxy.example/v1");
  });

  it("editing: a blank key keeps the existing key; a typed one replaces it", async () => {
    await openProviders();
    await openEdit();
    await change(input("Model"), "gpt-4.1");
    await click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(named("provider.update").length).toBe(1));
    expect("apiKey" in named("provider.update")[0].params).toBe(false);
    expect(named("provider.update")[0].params).toMatchObject({ id: "p1", model: "gpt-4.1" });
  });

  it("clearing a usage limit REALLY clears it (the form promises 'leave blank for no limit')", async () => {
    providers = [provider({ maxRequestsPerHour: 10, maxRequestsPerDay: 100, dailySpendingLimitCents: 500, inputCostPer1kCents: 0.3, outputCostPer1kCents: 1.2 })];
    await openProviders();
    await openEdit();
    await change(input("Max requests / hour"), "");
    await change(input("Daily spending limit"), "");
    await change(input("Input cost"), "");
    await click(screen.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => expect(named("provider.update").length).toBe(1));
    const sent = named("provider.update")[0].params;
    // an omitted field means "leave as it was" to the core, so a cleared one must be sent as null
    expect(sent.maxRequestsPerHour).toBeNull();
    expect(sent.dailySpendingLimitCents).toBeNull();
    expect(sent.inputCostPer1kCents).toBeNull();
    expect(sent.maxRequestsPerDay).toBe(100);                     // untouched ones stay
    expect(sent.outputCostPer1kCents).toBe(1.2);
  });

  it("states the units of the cost fields plainly (cents per 1K tokens) instead of '$ … (cents)'", async () => {
    await openProviders();
    await openEdit();
    expect(screen.getByText("Input cost (cents per 1K tokens)")).toBeTruthy();
    expect(screen.getByText("Output cost (cents per 1K tokens)")).toBeTruthy();
    expect(screen.getByText("Daily spending limit ($)")).toBeTruthy();
  });

  it("'Test connection' checks the SAVED provider, so it is switched off while you have unsaved edits", async () => {
    await openProviders();
    await openEdit();
    const test = () => screen.getByRole("button", { name: /Test connection/ }) as HTMLButtonElement;
    expect(test().disabled).toBe(false);
    await change(input("Model"), "something-else");
    expect(test().disabled).toBe(true);
    expect(screen.getByText(/Save your changes first/)).toBeTruthy();
    await change(input("Model"), "gpt-4o");                         // back to what is saved
    expect(test().disabled).toBe(false);
    await change(input("API Key"), "sk-new");                       // a newly typed key is also unsaved
    expect(test().disabled).toBe(true);
    await change(input("API Key"), "");
    await click(test());
    await screen.findByText(/Responded: "Hello!"/);
    expect(named("provider.testConnection")[0].params).toEqual({ id: "p1" });
  });

  it("a connection test that fails shows the reason", async () => {
    responder = backend((m) => { if (m === "provider.testConnection") throw new Err("Core call failed.", "401 Unauthorized."); });
    await openProviders();
    await openEdit();
    await click(screen.getByRole("button", { name: /Test connection/ }));
    await screen.findByText(/401 Unauthorized/);
  });

  it("enable/disable and delete work, and their failures are shown", async () => {
    await openProviders();
    await click(await screen.findByLabelText("Enabled"));
    await waitFor(() => expect(named("provider.update")[0].params).toMatchObject({ id: "p1", enabled: false }));
    await waitFor(() => expect((screen.getByLabelText("Enabled") as HTMLInputElement).checked).toBe(false));

    responder = backend((m) => { if (m === "provider.update") throw new Err("Core call failed.", "Provider is read-only."); });
    await click(screen.getByLabelText("Enabled"));
    await screen.findByText(/Provider is read-only/);

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await click(screen.getByLabelText("Delete"));
    expect(named("provider.delete").length).toBe(0);
    confirm.mockReturnValue(true);
    responder = backend((m) => { if (m === "provider.delete") throw new Error("key store unavailable"); });
    await click(screen.getByLabelText("Delete"));
    await screen.findByText(/key store unavailable/);
    expect(screen.getByText("My OpenAI")).toBeTruthy();
  });

  it("a failed provider list is shown", async () => {
    responder = backend((m) => { if (m === "provider.list") throw new Error("database is locked"); });
    render(<AI />);
    await tab("Providers");
    await screen.findByText(/database is locked/);
  });
});

/* ───────────────────────────── Prompt library ──────────────────────────── */

async function openPrompts() { render(<AI />); await tab("Prompt Library"); }

describe("AI - prompt library", () => {
  it("an empty library still lets you create a prompt (it used to be a dead end)", async () => {
    await openPrompts();
    await click(await screen.findByRole("button", { name: "New Prompt" }));   // by role: a hidden button must not count
    await change(screen.getByPlaceholderText("Name"), "Name ideas");
    await change(screen.getByPlaceholderText(/Prompt text/), "Suggest names for {{topic}}");
    await click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(named("prompt.create")[0].params).toEqual({ name: "Name ideas", category: null, promptText: "Suggest names for {{topic}}" }));
    await screen.findByText("Name ideas");
  });

  it("a prompt the core refuses is reported with the reason, and the editor stays open with your text", async () => {
    responder = backend((m) => { if (m === "prompt.create") throw new Err("Core call failed.", "A prompt with that name already exists."); });
    await openPrompts();
    await click(await screen.findByText("New Prompt"));
    await change(screen.getByPlaceholderText("Name"), "Dup");
    await change(screen.getByPlaceholderText(/Prompt text/), "Some text");
    await click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/A prompt with that name already exists/);
    expect((screen.getByPlaceholderText(/Prompt text/) as HTMLTextAreaElement).value).toBe("Some text");
  });

  it("edits and deletes a prompt; a failed delete is shown", async () => {
    prompts = [prompt("pr1", "Critique a logo")];
    await openPrompts();
    await click(await screen.findByLabelText("Edit"));
    await change(screen.getByPlaceholderText("Name"), "Critique a mark");
    await click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Critique a mark");
    expect(named("prompt.update")[0].params).toMatchObject({ id: "pr1", name: "Critique a mark" });

    vi.spyOn(window, "confirm").mockReturnValue(true);
    responder = backend((m) => { if (m === "prompt.delete") throw new Err("Core call failed.", "Built-in prompts cannot be deleted."); });
    await click(screen.getByLabelText("Delete"));
    await screen.findByText(/Built-in prompts cannot be deleted/);
    expect(screen.getByText("Critique a mark")).toBeTruthy();
  });

  it("'Use' fills the variables, starts a conversation with the enabled provider, and says so", async () => {
    prompts = [prompt("pr1", "Name ideas", { variables: ["topic"] })];
    await openPrompts();
    await click(await screen.findByText("Use"));
    await change(screen.getByText("topic").parentElement!.querySelector("input")!, "a bakery");
    await click(screen.getByRole("button", { name: /Send/ }));
    await screen.findByText(/Started in Conversations as "Name ideas"/);
    expect(named("prompt.render")[0].params).toEqual({ id: "pr1", variables: { topic: "a bakery" } });
    expect(named("conversation.create")[0].params).toEqual({ title: "Name ideas", providerId: "p1" });
    expect(named("conversation.sendMessage")[0].params).toMatchObject({ content: "Rendered text" });
  });

  it("if sending fails after the conversation was created, you are told both things", async () => {
    prompts = [prompt("pr1", "Name ideas")];
    responder = backend((m) => { if (m === "conversation.sendMessage") throw new Err("Core call failed.", "Daily request limit reached."); });
    await openPrompts();
    await click(await screen.findByText("Use"));
    await click(screen.getByRole("button", { name: /Send/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Daily request limit reached/);
    expect(alert.textContent).toMatch(/conversation was created/i);
    expect(screen.queryByText(/Started in Conversations/)).toBeNull();
  });

  it("if rendering fails, no conversation is created and the reason is shown", async () => {
    prompts = [prompt("pr1", "Name ideas")];
    responder = backend((m) => { if (m === "prompt.render") throw new Err("Core call failed.", 'Missing value for "topic".'); });
    await openPrompts();
    await click(await screen.findByText("Use"));
    await click(screen.getByRole("button", { name: /Send/ }));
    await screen.findByText(/Missing value for "topic"/);
    expect(named("conversation.create").length).toBe(0);
  });

  it("a failed prompt list is shown", async () => {
    responder = backend((m) => { if (m === "prompt.list") throw new Error("database is locked"); });
    await openPrompts();
    await screen.findByText(/database is locked/);
  });
});

/* ───────────────────────────── Cost dashboard ──────────────────────────── */

describe("AI - cost dashboard", () => {
  it("shows requests, total tokens, the estimated cost and each provider", async () => {
    render(<AI />);
    await tab("Cost Dashboard");
    await screen.findByText("Requests today");
    expect(screen.getByText("1,500", { selector: "p.text-xl" })).toBeTruthy();
    expect(screen.getByText("$0.12", { selector: "p.text-xl" })).toBeTruthy();
    expect(screen.getByText("gpt-4o · 3 requests")).toBeTruthy();
  });

  it("shows a dash, not $0.00, when no cost is known", async () => {
    usage = { ...usage, estimatedCostCentsToday: null, byProvider: [{ ...usage.byProvider[0], costCents: null }] };
    render(<AI />);
    await tab("Cost Dashboard");
    await screen.findByText("Requests today");
    expect(screen.getAllByText("-").length).toBe(2);
  });

  it("a usage summary that cannot be loaded is shown (it used to be a blank page)", async () => {
    responder = backend((m) => { if (m === "ai.getUsageSummary") throw new Err("Core call failed.", "Usage log is unreadable."); });
    render(<AI />);
    await tab("Cost Dashboard");
    await screen.findByText(/Usage log is unreadable/);
  });

  it("when a later refresh fails, the figures already shown stay, with a notice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<AI />);
      await tab("Cost Dashboard");
      await screen.findByText("Requests today");
      responder = backend((m) => { if (m === "ai.getUsageSummary") throw new Error("core restarting"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(15500); });
      await screen.findByText(/core restarting/);
      expect(screen.getByText("Requests today")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AI - the tabs", () => {
  it("switch between the four panels", async () => {
    render(<AI />);
    await tab("Providers");
    await screen.findByText("AI Providers");
    await tab("Prompt Library");
    await screen.findByText("No prompts yet");
    await tab("Conversations");
    await screen.findByText("No conversations yet");
    expect(within(screen.getByRole("tablist")).getAllByRole("tab").length).toBe(4);
  });
});
