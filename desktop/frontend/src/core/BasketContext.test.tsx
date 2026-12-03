import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor, cleanup } from "@testing-library/react";

const calls: { method: string; params: any }[] = [];
const handlers: Record<string, Function[]> = {};
let responder: (method: string, params: any) => any;
vi.mock("./client", () => ({
  callCore: vi.fn(async (method: string, params: any) => { calls.push({ method, params }); return responder(method, params); }),
  onCoreEvent: vi.fn(async (name: string, cb: Function) => {
    (handlers[name] ??= []).push(cb);
    return () => { handlers[name] = (handlers[name] ?? []).filter((f) => f !== cb); };
  }),
}));

import { BasketProvider, useBaskets, type Basket } from "./BasketContext";
import { SettingsProvider } from "./useSettings";

const SAVED: Basket[] = [{ id: "b1", name: "Poster fonts", createdAt: "2026-01-01T00:00:00Z", fonts: [{ fontId: "f1", fileName: "Roboto.ttf", styleName: null, weight: 400, isItalic: false, isVariable: false, format: "ttf", activatedAt: null, addedAt: "2026-01-01T00:00:00Z" }] }];

function Probe() {
  const { baskets, createBasket } = useBaskets();
  return (
    <div>
      <p data-testid="names">{baskets.map((b) => b.name).join("|")}</p>
      <button onClick={() => createBasket("New basket")}>make</button>
    </div>
  );
}
const basketWrites = () => calls.filter((c) => c.method === "settings.set" && c.params.key === "ui.baskets");
const sleep = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let coreUp: boolean;
beforeEach(() => {
  cleanup(); calls.length = 0; for (const k of Object.keys(handlers)) delete handlers[k];
  coreUp = true;
  responder = (m) => {
    if (m === "settings.getAll") { if (!coreUp) throw new Error("core not started"); return { "ui.baskets": JSON.stringify(SAVED), "ui.baskets.activeId": "b1" }; }
    if (!coreUp) throw new Error("core not started");
    return {};
  };
});
afterEach(() => { vi.useRealTimers(); });

describe("BasketProvider - saved baskets are never overwritten by an empty list", () => {
  it("shows the saved baskets once the settings arrive", async () => {
    render(<SettingsProvider><BasketProvider><Probe /></BasketProvider></SettingsProvider>);
    await waitFor(() => expect(screen.getByTestId("names").textContent).toBe("Poster fonts"));
  });

  it("loading the saved baskets writes nothing back - in particular never an empty list in between", async () => {
    render(<SettingsProvider><BasketProvider><Probe /></BasketProvider></SettingsProvider>);
    await waitFor(() => expect(screen.getByTestId("names").textContent).toBe("Poster fonts"));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });         // let any write that is going to happen, happen
    expect(calls.filter((c) => c.method === "settings.set")).toEqual([]);            // nothing changed, so nothing is saved (this used to rewrite them on every launch)
  });

  it("if the core is not reachable, nothing is written at all - even after the settings load has given up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    coreUp = false;
    render(<SettingsProvider><BasketProvider><Probe /></BasketProvider></SettingsProvider>);
    await sleep(20000);                                                              // every retry has failed; the app carries on with defaults
    expect(basketWrites().length).toBe(0);                                           // the saved baskets must not be replaced with "[]"
  });

  it("when the core comes up late, the saved baskets appear and are not wiped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    coreUp = false;
    render(<SettingsProvider><BasketProvider><Probe /></BasketProvider></SettingsProvider>);
    await sleep(20000);                                                              // gave up
    coreUp = true;
    await act(async () => { (handlers["application.started"] ?? []).forEach((f) => f({})); });
    await waitFor(() => expect(screen.getByTestId("names").textContent).toBe("Poster fonts"));
    for (const w of basketWrites()) expect(JSON.parse(w.params.value)).toEqual(SAVED);
  });

  it("changes are saved once the baskets have really been loaded", async () => {
    render(<SettingsProvider><BasketProvider><Probe /></BasketProvider></SettingsProvider>);
    await waitFor(() => expect(screen.getByTestId("names").textContent).toBe("Poster fonts"));
    await act(async () => { screen.getByText("make").click(); });
    await waitFor(() => expect(JSON.parse(basketWrites().at(-1)!.params.value).map((b: Basket) => b.name)).toEqual(["Poster fonts", "New basket"]));
  });
});
