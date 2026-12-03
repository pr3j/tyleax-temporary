/**
 * Window/taskbar/tray icon, repainted from the tyleax.svg geometry in the
 * active theme's accent color. The browser cannot call setWindowIcon on a
 * Tauri window with an SVG, so the mark is rasterized onto a transparent
 * canvas (straight RGBA, no background fill) and handed to the Rust shell,
 * which applies the same bitmap to the main window icon and the tray icon.
 *
 * Called on startup and again on every theme/accent change so the title
 * bar, taskbar, and tray stay in step with the sidebar logo.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  TYLEAX_MARK_PATH,
  TYLEAX_MARK_VIEWBOX_HEIGHT,
  TYLEAX_MARK_VIEWBOX_WIDTH,
} from "./tyleaxMark";

/** 64px covers the 32px taskbar icon at 200% DPI without a huge IPC payload. */
const ICON_SIZE = 64;

function rasterizeMark(color: string): Uint8Array | null {
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Transparent by construction: nothing is painted behind the path.
  const padding = ICON_SIZE * 0.06;
  const scaleX = (ICON_SIZE - padding * 2) / TYLEAX_MARK_VIEWBOX_WIDTH;
  const scaleY = (ICON_SIZE - padding * 2) / TYLEAX_MARK_VIEWBOX_HEIGHT;
  ctx.setTransform(scaleX, 0, 0, scaleY, padding, padding);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(TYLEAX_MARK_PATH));

  return new Uint8Array(ctx.getImageData(0, 0, ICON_SIZE, ICON_SIZE).data);
}

export async function applyThemeIcon(color: string): Promise<void> {
  const rgba = rasterizeMark(color);
  if (!rgba) return;
  await invoke("set_theme_icon", {
    rgba: Array.from(rgba),
    width: ICON_SIZE,
    height: ICON_SIZE,
  });
}
