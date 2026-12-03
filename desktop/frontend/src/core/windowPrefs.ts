/**
 * A few raw Tauri commands, not core RPC methods - they configure the
 * Rust shell itself (tray behavior, window visibility/size), which has
 * nothing to do with the Python core engine, so they bypass callCore's
 * core_call bridge entirely. See src-tauri/src/tray.rs for what each
 * one actually does and why Rust can't just read these preferences
 * itself.
 */
import { invoke } from "@tauri-apps/api/core";

export function setWindowPrefs(closeToTray: boolean, startMinimized: boolean): Promise<void> {
  return invoke("set_window_prefs", { closeToTray, startMinimized });
}

export function applyStartMinimized(startMinimized: boolean): Promise<void> {
  return invoke("apply_start_minimized", { startMinimized });
}

export function applyWindowSize(width: number, height: number): Promise<void> {
  return invoke("apply_window_size", { width, height });
}

/** Default-window-size choices shown in Settings, keyed as "WxH". */
export const WINDOW_SIZE_OPTIONS: { value: string; label: string }[] = [
  { value: "remember", label: "Remember my last size" },
  { value: "1280x720", label: "1280 × 720" },
  { value: "1366x768", label: "1366 × 768" },
  { value: "1440x900", label: "1440 × 900" },
  { value: "1536x864", label: "1536 × 864" },
  { value: "1600x900", label: "1600 × 900" },
  { value: "1920x1080", label: "1920 × 1080" },
  { value: "2560x1440", label: "2560 × 1440" },
];

/**
 * Turns a `window.size` setting value ("1280x720") into pixel
 * dimensions, or null for "remember" / anything unparsable - the app
 * then leaves the window alone.
 */
export function parseWindowSize(value: string): { width: number; height: number } | null {
  const match = /^(\d{3,5})x(\d{3,5})$/.exec(value);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}
