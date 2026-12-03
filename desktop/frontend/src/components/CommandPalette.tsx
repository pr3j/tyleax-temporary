import { useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faMagnifyingGlass, faSun } from "@fortawesome/free-solid-svg-icons";
import { WORKSPACES } from "../workspaces";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: typeof faMagnifyingGlass;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectWorkspace: (id: string) => void;
  onToggleTheme: () => void;
}

export function CommandPalette({ open, onClose, onSelectWorkspace, onToggleTheme }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands: Command[] = useMemo(
    () => [
      ...WORKSPACES.map((ws) => ({
        id: `workspace:${ws.id}`,
        label: `Go to ${ws.label}`,
        hint: ws.implemented ? undefined : `Stage ${ws.stage}`,
        icon: ws.icon,
        run: () => onSelectWorkspace(ws.id),
      })),
      {
        id: "toggle-theme",
        label: "Toggle dark / light theme",
        icon: faSun,
        run: onToggleTheme,
      },
    ],
    [onSelectWorkspace, onToggleTheme],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q));
  }, [commands, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setHighlighted(0);
      // Focus after the modal has actually mounted.
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setHighlighted(0);
  }, [query]);

  if (!open) return null;

  function execute(index: number) {
    const command = filtered[index];
    if (!command) return;
    command.run();
    onClose();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((h) => Math.min(h + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      execute(highlighted);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[15vh]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-lg border border-hairline bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-hairline px-3.5 py-2.5">
          <FontAwesomeIcon icon={faMagnifyingGlass} className="text-[12px] text-ink-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a workspace or run a command…"
            className="w-full bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
          />
          <kbd className="rounded border border-hairline px-1.5 py-0.5 text-[10px] text-ink-muted">
            Esc
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <p className="px-3 py-4 text-center text-[12px] text-ink-muted">No matches.</p>
          ) : (
            filtered.map((command, index) => (
              <button
                key={command.id}
                onClick={() => execute(index)}
                onMouseEnter={() => setHighlighted(index)}
                className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] ${
                  index === highlighted ? "bg-elevated text-ink" : "text-ink-muted"
                }`}
              >
                <FontAwesomeIcon icon={command.icon} className="w-3.5 text-[11px]" />
                <span className="flex-1 truncate">{command.label}</span>
                {command.hint && (
                  <span className="shrink-0 text-[10px] uppercase tracking-wide text-ink-muted/70">
                    {command.hint}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
