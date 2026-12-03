/**
 * A curated palette rather than a free-form color picker - every option is
 * chosen to stay legible against both the dark and light surfaces, so
 * "fully customizable accent" (Part 3) can't produce an illegible pairing.
 */
export interface AccentOption {
  id: string;
  label: string;
  color: string;
  soft: string;
}

export const ACCENT_OPTIONS: AccentOption[] = [
  { id: "brass", label: "Brass", color: "#c9a227", soft: "#e0bd52" },
  { id: "crimson", label: "Crimson", color: "#b5484a", soft: "#d47274" },
  { id: "ivy", label: "Ivy", color: "#4f9d69", soft: "#74bd8c" },
  { id: "cobalt", label: "Cobalt", color: "#4472ca", soft: "#6f96e0" },
  { id: "violet", label: "Violet", color: "#8b6fd1", soft: "#ab94e3" },
  { id: "slate", label: "Slate", color: "#6b7688", soft: "#8d97a6" },
];

export const DEFAULT_ACCENT_ID = "brass";

export function getAccent(id: string | undefined): AccentOption {
  return ACCENT_OPTIONS.find((a) => a.id === id) ?? ACCENT_OPTIONS[0];
}

/** Applies an accent's colors as CSS custom properties on the root element. */
export function applyAccent(id: string | undefined): void {
  const accent = getAccent(id);
  document.documentElement.style.setProperty("--color-accent", accent.color);
  document.documentElement.style.setProperty("--color-accent-soft", accent.soft);
}
