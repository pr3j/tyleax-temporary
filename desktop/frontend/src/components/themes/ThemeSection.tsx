import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCheck,
  faDownload,
  faFileImport,
  faPen,
  faPlus,
  faTrash,
  faTriangleExclamation,
} from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { THEME_COLOR_FIELDS, newThemeId, sanitizeTheme, type Theme } from "../../core/themes";
import { ThemeEditor } from "./ThemeEditor";

interface ThemeSectionProps {
  customThemes: Theme[];
  activeCustomId: string;
  onSaveCustomTheme: (theme: Theme) => void;
  onDeleteCustomTheme: (id: string) => void;
  onActivateCustomTheme: (id: string) => void;
}

interface MarketEntry {
  id: string;
  name: string;
  author: string;
  mode: "dark" | "light";
  colors: Theme["colors"];
}

function Swatches({ theme, small }: { theme: { colors: Theme["colors"] }; small?: boolean }) {
  return (
    <span className="flex gap-0.5">
      {THEME_COLOR_FIELDS.map((field) => (
        <span
          key={field.key}
          title={field.label}
          className={`rounded-full border border-black/20 ${small ? "h-3.5 w-3.5" : "h-4.5 w-4.5"}`}
          style={{ backgroundColor: theme.colors[field.key] }}
        />
      ))}
    </span>
  );
}

function exportTheme(theme: Theme) {
  const blob = new Blob([JSON.stringify(theme, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${theme.name.replace(/[^a-z0-9-_ ]/gi, "").trim().replace(/\s+/g, "-")}.theme.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * The Themes section of Settings: create/edit/delete your own themes
 * entirely in-app, import and export them as portable .json files, and
 * browse the file-based theme market (drop .json files into
 * <data_dir>/themes to publish to your own machine).
 */
export function ThemeSection({
  customThemes,
  activeCustomId,
  onSaveCustomTheme,
  onDeleteCustomTheme,
  onActivateCustomTheme,
}: ThemeSectionProps) {
  const [editing, setEditing] = useState<Theme | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [market, setMarket] = useState<MarketEntry[]>([]);
  const [marketFolder, setMarketFolder] = useState("");
  const [marketError, setMarketError] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshMarket = useCallback(() => {
    callCore<{ themes: MarketEntry[]; folder: string }>("theme.marketList")
      .then((r) => {
        setMarket(r.themes);
        setMarketFolder(r.folder);
        setMarketError(false);
      })
      .catch(() => setMarketError(true));
  }, []);

  useEffect(() => {
    refreshMarket();
  }, [refreshMarket]);

  function handleImportFile(file: File) {
    setImportError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const theme = sanitizeTheme(JSON.parse(String(reader.result)));
        if (!theme) {
          setImportError("That file doesn't look like a valid theme - it needs a name, a mode, and all twelve colors.");
          return;
        }
        onSaveCustomTheme(theme);
      } catch {
        setImportError("Couldn't read that file as JSON.");
      }
    };
    reader.readAsText(file);
  }

  function installFromMarket(entry: MarketEntry) {
    const theme: Theme = {
      id: customThemes.some((t) => t.id === entry.id) ? newThemeId() : entry.id,
      name: entry.name,
      author: entry.author,
      mode: entry.mode,
      colors: entry.colors,
    };
    onSaveCustomTheme(theme);
  }

  return (
    <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h2 className="text-[13px] font-semibold text-ink">Themes</h2>
          <p className="mt-0.5 text-[12px] text-ink-muted">
            Build your own look entirely in-app, or import/export themes as portable files.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1.5 text-[12px] text-ink-muted hover:text-ink"
          >
            <FontAwesomeIcon icon={faFileImport} className="text-[10px]" /> Import
          </button>
          <button
            onClick={() => {
              setEditing(null);
              setEditorOpen(true);
            }}
            className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[12px] font-medium text-base"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> Create theme
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleImportFile(file);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {importError && (
        <p role="alert" className="mb-3 flex items-center gap-1.5 text-[11px] text-danger">
          <FontAwesomeIcon icon={faTriangleExclamation} className="text-[10px]" />
          {importError}
        </p>
      )}

      <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
        Built-in
      </p>
      <div className="mb-3 rounded-md border border-hairline bg-elevated px-3 py-2 text-[12px] text-ink-muted">
        Dark & Light modes with the six accent swatches above - active whenever no custom theme is.
      </div>

      <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
        Your themes ({customThemes.length})
      </p>
      {customThemes.length === 0 ? (
        <p className="mb-3 text-[12px] text-ink-muted">
          Nothing yet - create one above, or install from the market below.
        </p>
      ) : (
        <ul className="mb-3 space-y-2">
          {customThemes.map((theme) => {
            const active = theme.id === activeCustomId;
            return (
              <li
                key={theme.id}
                className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 ${
                  active ? "border-accent bg-elevated" : "border-hairline"
                }`}
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
                    {theme.name}
                    {active && (
                      <span className="rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                        Active
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] capitalize text-ink-muted">
                    {theme.mode}
                    {theme.author ? ` · by ${theme.author}` : ""}
                  </p>
                  <div className="mt-1.5">
                    <Swatches theme={theme} small />
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {!active ? (
                    <button
                      onClick={() => onActivateCustomTheme(theme.id)}
                      className="flex items-center gap-1 rounded-md border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:border-accent hover:text-ink"
                    >
                      <FontAwesomeIcon icon={faCheck} className="text-[9px]" /> Apply
                    </button>
                  ) : (
                    <button
                      onClick={() => onActivateCustomTheme("")}
                      className="rounded-md border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                    >
                      Back to built-in
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setEditing(theme);
                      setEditorOpen(true);
                    }}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                    aria-label="Edit theme"
                  >
                    <FontAwesomeIcon icon={faPen} className="text-[10px]" />
                  </button>
                  <button
                    onClick={() => exportTheme(theme)}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                    aria-label="Export theme"
                    title="Export as .json"
                  >
                    <FontAwesomeIcon icon={faDownload} className="text-[10px]" />
                  </button>
                  <button
                    onClick={() => {
                      if (confirm(`Delete theme "${theme.name}"?`)) onDeleteCustomTheme(theme.id);
                    }}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-danger"
                    aria-label="Delete theme"
                  >
                    <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mb-2 mt-4 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
        Theme market
      </p>
      {marketError ? (
        <p className="flex items-center gap-1.5 text-[11px] text-danger">
          <FontAwesomeIcon icon={faTriangleExclamation} className="text-[10px]" />
          Couldn't read the market folder.
        </p>
      ) : market.length === 0 ? (
        <p className="mb-2 rounded-md border border-dashed border-hairline px-3 py-2.5 text-[12px] text-ink-muted">
          Market's empty. Drop any exported theme file into{" "}
          <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[11px]">{marketFolder}</code>{" "}
          and it appears here, ready to install - your own personal theme store.
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {market.map((entry) => {
              const installed = customThemes.some((t) => t.id === entry.id);
              return (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-3 rounded-md border border-hairline px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-medium text-ink">{entry.name}</p>
                    <p className="mt-0.5 text-[11px] capitalize text-ink-muted">
                      {entry.mode}
                      {entry.author ? ` · by ${entry.author}` : ""}
                    </p>
                    <div className="mt-1.5">
                      <Swatches theme={entry} small />
                    </div>
                  </div>
                  <button
                    onClick={() => installFromMarket(entry)}
                    disabled={installed}
                    className="shrink-0 rounded-md bg-accent px-2.5 py-1 text-[11.5px] font-medium text-base disabled:opacity-50"
                  >
                    {installed ? "Installed" : "Install"}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-[11px] text-ink-muted">
            Folder: <code className="rounded bg-elevated px-1 py-0.5 font-mono text-[10.5px]">{marketFolder}</code>
          </p>
        </>
      )}

      {editorOpen && (
        <ThemeEditor
          initial={editing}
          onClose={() => setEditorOpen(false)}
          onSave={(theme) => {
            onSaveCustomTheme(theme);
            setEditorOpen(false);
          }}
        />
      )}
    </section>
  );
}
