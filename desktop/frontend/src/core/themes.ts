/**
 * Theme engine. A theme is a named set of the twelve CSS color tokens the
 * whole UI is built from, plus a mode ("dark" | "light") that picks the
 * starting palette. Built-in look = mode + accent swatch (Stage 2's
 * system); a custom theme replaces all twelve tokens at once.
 *
 * Themes are stored as JSON in the settings KV store under
 * `theme.customThemes`, with `theme.activeCustom` naming the active one
 * ("" = built-in mode + accent). The theme market is file-based: .json
 * theme files dropped into <data_dir>/themes are listed by
 * `theme.marketList` and can be installed with one click.
 */

import { getAccent } from "./accent";

export interface ThemeColors {
  base: string;
  surface: string;
  elevated: string;
  hairline: string;
  ink: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
}

export interface Theme {
  id: string;
  name: string;
  author: string;
  mode: "dark" | "light";
  colors: ThemeColors;
}

/** Editor order + labels for the color pickers. */
export const THEME_COLOR_FIELDS: { key: keyof ThemeColors; label: string }[] = [
  { key: "base", label: "Background" },
  { key: "surface", label: "Surface" },
  { key: "elevated", label: "Elevated" },
  { key: "hairline", label: "Border" },
  { key: "ink", label: "Text" },
  { key: "inkMuted", label: "Muted text" },
  { key: "accent", label: "Accent" },
  { key: "accentSoft", label: "Accent soft" },
  { key: "success", label: "Success" },
  { key: "warning", label: "Warning" },
  { key: "danger", label: "Danger" },
  { key: "info", label: "Info" },
];

/** The same palettes index.css ships as defaults per mode. */
export const BUILTIN_PALETTES: Record<"dark" | "light", ThemeColors> = {
  dark: {
    base: "#15151a",
    surface: "#1c1c22",
    elevated: "#26262e",
    hairline: "#2f2f38",
    ink: "#e8e6e3",
    inkMuted: "#8b8a94",
    accent: "#c9a227",
    accentSoft: "#e0bd52",
    success: "#4caf7d",
    warning: "#d9a441",
    danger: "#e0645a",
    info: "#5b9bd5",
  },
  light: {
    base: "#f7f5f0",
    surface: "#ffffff",
    elevated: "#efece4",
    hairline: "#ddd8cc",
    ink: "#1c1b1a",
    inkMuted: "#6b6862",
    accent: "#c9a227",
    accentSoft: "#e0bd52",
    success: "#4caf7d",
    warning: "#d9a441",
    danger: "#e0645a",
    info: "#5b9bd5",
  },
};

const HEX_RE = /^#[0-9a-fA-F]{3,6}$/;

function sanitizeColors(raw: unknown, mode: "dark" | "light"): ThemeColors | null {
  if (typeof raw !== "object" || raw === null) return null;
  const src = raw as Record<string, unknown>;
  const colors = { ...BUILTIN_PALETTES[mode] };
  for (const field of THEME_COLOR_FIELDS) {
    const value = src[field.key];
    if (typeof value === "string" && HEX_RE.test(value)) {
      colors[field.key] = value.length === 4 ? expandHex(value) : value.toLowerCase();
    } else if (value !== undefined) {
      return null;
    }
  }
  return colors;
}

function expandHex(hex: string): string {
  return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
}

/**
 * Validates + normalizes an arbitrary JSON value into a Theme, or null.
 * Used by imports and the market scanner so a malformed file can never
 * crash the app or corrupt the settings store.
 */
export function sanitizeTheme(raw: unknown): Theme | null {
  if (typeof raw !== "object" || raw === null) return null;
  const src = raw as Record<string, unknown>;
  const name = src.name;
  const mode = src.mode;
  if (typeof name !== "string" || !name.trim()) return null;
  if (mode !== "dark" && mode !== "light") return null;
  const colors = sanitizeColors(src.colors, mode);
  if (!colors) return null;
  return {
    id: typeof src.id === "string" && src.id ? src.id : newThemeId(),
    name: name.trim(),
    author: typeof src.author === "string" ? src.author : "",
    mode,
    colors,
  };
}

export function newThemeId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Sets all twelve tokens inline - custom themes override everything. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  for (const field of THEME_COLOR_FIELDS) {
    root.style.setProperty(`--color-${field.key}`, theme.colors[field.key]);
  }
}

/** Restores a built-in palette by writing its exact tokens inline. */
export function applyBuiltinPalette(mode: "dark" | "light", accentId: string): void {
  const palette = BUILTIN_PALETTES[mode];
  const root = document.documentElement;
  for (const field of THEME_COLOR_FIELDS) {
    root.style.setProperty(`--color-${field.key}`, palette[field.key]);
  }
  const accent = getAccent(accentId);
  root.style.setProperty("--color-accent", accent.color);
  root.style.setProperty("--color-accent-soft", accent.soft);
}

export function parseCustomThemes(value: string): Theme[] {
  if (!value) return [];
  try {
    const raw = JSON.parse(value);
    if (!Array.isArray(raw)) return [];
    return raw.map(sanitizeTheme).filter((t): t is Theme => t !== null);
  } catch {
    return [];
  }
}

export function serializeCustomThemes(themes: Theme[]): string {
  return JSON.stringify(themes);
}
