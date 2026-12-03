import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, cleanup, waitFor } from "@testing-library/react";

const autostart = { isEnabled: vi.fn(), enable: vi.fn(), disable: vi.fn() };
vi.mock("@tauri-apps/plugin-autostart", () => ({ isEnabled: () => autostart.isEnabled(), enable: () => autostart.enable(), disable: () => autostart.disable() }));
vi.mock("../core/client", () => ({ callCore: vi.fn(), onCoreEvent: vi.fn(async () => () => undefined), CoreCallError: class extends Error {} }));
vi.mock("../components/themes/ThemeSection", () => ({ ThemeSection: () => <div data-testid="themes" /> }));

import { Settings } from "./Settings";

const props = () => ({
  theme: "dark" as const, onSetTheme: vi.fn(), accentId: "teal", onSetAccent: vi.fn(),
  closeToTray: false, onSetCloseToTray: vi.fn(), startMinimized: false, onSetStartMinimized: vi.fn(),
  windowSize: "default", onSetWindowSize: vi.fn(), customThemes: [], activeCustomId: "", onSaveCustomTheme: vi.fn(), onDeleteCustomTheme: vi.fn(), onActivateCustomTheme: vi.fn(),
});
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const launchToggle = () => screen.getByText("Launch Tyleax when you log in").closest("div")!.parentElement!.querySelector("[role=switch],input[type=checkbox],button") as HTMLElement;

beforeEach(() => {
  cleanup();
  autostart.isEnabled.mockReset().mockResolvedValue(false);
  autostart.enable.mockReset().mockResolvedValue(undefined);
  autostart.disable.mockReset().mockResolvedValue(undefined);
});

describe("Settings", () => {
  it("passes theme, accent, tray and window-size choices straight through", async () => {
    const p = props();
    render(<Settings {...p} />);
    await click(screen.getByRole("button", { name: "light" }));
    expect(p.onSetTheme).toHaveBeenCalledWith("light");
    await click(screen.getAllByTitle(/./).find((b) => b.tagName === "BUTTON")!);
    expect(p.onSetAccent).toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: screen.getAllByRole("option")[1].getAttribute("value") } });
    expect(p.onSetWindowSize).toHaveBeenCalled();
  });

  it("the 'launch at login' switch shows what the OS has registered, and changes it", async () => {
    autostart.isEnabled.mockResolvedValue(true);
    render(<Settings {...props()} />);
    await waitFor(() => expect(launchToggle().getAttribute("aria-checked") ?? String((launchToggle() as HTMLInputElement).checked)).toBe("true"));
    await click(launchToggle());
    await waitFor(() => expect(autostart.disable).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(launchToggle().getAttribute("aria-checked") ?? String((launchToggle() as HTMLInputElement).checked)).toBe("false"));
    await click(launchToggle());
    await waitFor(() => expect(autostart.enable).toHaveBeenCalledTimes(1));
  });

  it("if it cannot be changed, it says WHY (the real reason), not only a fixed guess", async () => {
    autostart.enable.mockRejectedValue(new Error("Access is denied (registry key HKCU\\Run)."));
    render(<Settings {...props()} />);
    await screen.findByText("Launch Tyleax when you log in");
    await click(launchToggle());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Access is denied/);
    expect(alert.textContent).toMatch(/full desktop build/);                       // the dev-preview hint stays as a hint
  });

  it("two quick clicks make one change to the OS, not two racing ones", async () => {
    let release!: () => void;
    autostart.enable.mockImplementation(() => new Promise<void>((r) => { release = r; }));
    render(<Settings {...props()} />);
    await screen.findByText("Launch Tyleax when you log in");
    await click(launchToggle());
    await click(launchToggle());
    await act(async () => { release(); await Promise.resolve(); });
    expect(autostart.enable.mock.calls.length + autostart.disable.mock.calls.length).toBe(1);
  });

  it("does not describe the app with development-stage wording", async () => {
    render(<Settings {...props()} />);
    await screen.findByText("About this build");
    expect(document.body.textContent).not.toMatch(/Stage \d/);
  });
});
