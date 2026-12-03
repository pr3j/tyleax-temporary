import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faXmark } from "@fortawesome/free-solid-svg-icons";
import {
  BUILTIN_PALETTES,
  THEME_COLOR_FIELDS,
  newThemeId,
  type Theme,
} from "../../core/themes";

interface ThemeEditorProps {
  /** null = brand-new theme; otherwise editing this one. */
  initial: Theme | null;
  onSave: (theme: Theme) => void;
  onClose: () => void;
}

/**
 * The in-app theme maker: name + mode + all twelve color tokens, with a
 * live miniature preview so a theme can be judged without committing.
 * Everything here is pure frontend state until Save; nothing touches
 * config files.
 */
export function ThemeEditor({ initial, onSave, onClose }: ThemeEditorProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [author, setAuthor] = useState(initial?.author ?? "");
  const [mode, setMode] = useState<"dark" | "light">(initial?.mode ?? "dark");
  const [colors, setColors] = useState(() => ({
    ...BUILTIN_PALETTES[initial?.mode ?? "dark"],
    ...(initial?.colors ?? {}),
  }));

  function setColor(key: keyof typeof colors, value: string) {
    setColors((prev) => ({ ...prev, [key]: value }));
  }

  function switchMode(next: "dark" | "light") {
    setMode(next);
    // Colors not meaningful for the new mode? Keep what the user picked -
    // only the base palette seeds the defaults on a fresh creation.
  }

  function handleSave() {
    if (!name.trim()) return;
    onSave({
      id: initial?.id ?? newThemeId(),
      name: name.trim(),
      author: author.trim(),
      mode,
      colors,
    });
  }

  const hexValid = (hex: string) => /^#[0-9a-fA-F]{3,6}$/.test(hex);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
        <header className="flex items-center justify-between border-b border-hairline px-5 py-3.5">
          <h2 className="text-[13.5px] font-semibold text-ink">
            {initial ? "Edit theme" : "Create theme"}
          </h2>
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink"
            aria-label="Close"
          >
            <FontAwesomeIcon icon={faXmark} className="text-[13px]" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Name
              </span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Midnight Garden"
                className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[12.5px] text-ink outline-none transition-colors focus:border-accent"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Author
              </span>
              <input
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="Optional - shown in the market"
                className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[12.5px] text-ink outline-none transition-colors focus:border-accent"
              />
            </label>
          </div>

          <div>
            <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
              Base mode
            </span>
            <div className="flex gap-2">
              {(["dark", "light"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => switchMode(m)}
                  className={`rounded-md border px-3.5 py-1.5 text-[12.5px] capitalize transition-colors ${
                    mode === m
                      ? "border-accent bg-elevated text-ink"
                      : "border-hairline text-ink-muted hover:text-ink"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <span className="block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
              Colors
            </span>
            {THEME_COLOR_FIELDS.map((field) => (
              <div key={field.key} className="flex items-center gap-2.5">
                <label className="flex w-28 items-center gap-2 text-[12px] text-ink">
                  <input
                    type="color"
                    value={hexValid(colors[field.key]) ? expandHexInput(colors[field.key]) : "#000000"}
                    onChange={(e) => setColor(field.key, e.target.value)}
                    className="h-6 w-8 cursor-pointer rounded border border-hairline bg-transparent"
                  />
                  {field.label}
                </label>
                <input
                  type="text"
                  value={colors[field.key]}
                  onChange={(e) => setColor(field.key, e.target.value)}
                  className={`w-24 rounded-md border bg-elevated px-2 py-1 font-mono text-[11.5px] text-ink outline-none transition-colors focus:border-accent ${
                    hexValid(colors[field.key]) ? "border-hairline" : "border-danger"
                  }`}
                />
              </div>
            ))}
          </div>

          <div>
            <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-wide text-ink-muted">
              Preview
            </span>
            <div
              className="space-y-2 rounded-lg border p-3"
              style={{
                backgroundColor: colors.base,
                borderColor: colors.hairline,
                color: colors.ink,
              }}
            >
              <p className="text-[13px] font-semibold" style={{ color: colors.ink }}>
                {name.trim() || "Untitled theme"}
              </p>
              <p className="text-[11.5px]" style={{ color: colors.inkMuted }}>
                Surface cards sit on the background; muted text stays readable.
              </p>
              <div className="flex gap-1.5">
                {THEME_COLOR_FIELDS.map((field) => (
                  <span
                    key={field.key}
                    title={field.label}
                    className="h-5 w-5 rounded-full border border-black/20"
                    style={{ backgroundColor: colors[field.key] }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span
                  className="rounded-md px-2.5 py-1 text-[11px] font-medium"
                  style={{ backgroundColor: colors.accent, color: colors.base }}
                >
                  Accent button
                </span>
                <span
                  className="rounded-md border px-2.5 py-1 text-[11px]"
                  style={{ borderColor: colors.hairline, color: colors.ink }}
                >
                  Secondary
                </span>
              </div>
            </div>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
          <button
            onClick={onClose}
            className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={!name.trim()}
            className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
          >
            {initial ? "Save changes" : "Create theme"}
          </button>
        </footer>
      </div>
    </div>
  );
}

function expandHexInput(hex: string): string {
  if (hex.length === 4) {
    return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return hex.length === 6 ? `#${hex.slice(1).toLowerCase()}` : "#000000";
}
