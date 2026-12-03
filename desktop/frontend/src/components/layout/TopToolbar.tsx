import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faMagnifyingGlass } from "@fortawesome/free-solid-svg-icons";
import type { WorkspaceDef } from "../../workspaces";

interface TopToolbarProps {
  workspace: WorkspaceDef;
  onOpenCommandPalette: () => void;
}

export function TopToolbar({ workspace, onOpenCommandPalette }: TopToolbarProps) {
  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-hairline bg-surface px-4">
      <div className="flex items-baseline gap-2">
        <h1 className="text-[13px] font-semibold text-ink">{workspace.label}</h1>
        <span className="hidden text-[11px] text-ink-muted sm:inline">{workspace.description}</span>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          onClick={onOpenCommandPalette}
          title="Command palette"
          className="flex h-7 items-center gap-1.5 rounded-md px-2 text-ink-muted transition-colors hover:bg-elevated hover:text-ink"
        >
          <FontAwesomeIcon icon={faMagnifyingGlass} className="text-[11px]" />
          <kbd className="rounded border border-hairline px-1 text-[10px]">⌘K</kbd>
        </button>
      </div>
    </header>
  );
}
