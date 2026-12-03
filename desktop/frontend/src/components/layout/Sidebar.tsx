import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { WORKSPACES } from "../../workspaces";
import { BasketSection } from "../baskets/BasketSection";
import { NotesSection, TodoSection } from "../sidebar/TodoNotes";
import { TyleaxMark } from "../ui/TyleaxMark";

interface SidebarProps {
  activeId: string;
  onSelect: (id: string) => void;
}

/**
 * Three vertical regions: a fixed header, the workspace list (the only
 * part allowed to grow or scroll), and the fixed-height tool stack.
 * TODO, NOTES, and BASKET are equal `.side-tool` boxes - each with its
 * own two-row scrolling list - pinned under Settings, so nothing at the
 * bottom can be clipped no matter how short the window gets.
 */
export function Sidebar({ activeId, onSelect }: SidebarProps) {
  return (
    <nav className="flex w-56 shrink-0 flex-col border-r border-hairline bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-hairline px-3.5">
        <TyleaxMark className="h-5 w-5 shrink-0 text-accent" />
        <span className="text-[13px] font-semibold tracking-tight text-ink">Tyleax</span>
      </div>

      {/* No flex-grow: the tool stack follows Settings with only the
          wrapper's padding between them. Where the window is short the
          list shrinks (min-h-0) and scrolls; the tools never do. */}
      <div className="min-h-0 overflow-y-auto py-2">
        <ul className="space-y-0.5 px-2">
          {WORKSPACES.map((ws) => {
            const active = ws.id === activeId;
            return (
              <li key={ws.id}>
                <button
                  onClick={() => onSelect(ws.id)}
                  title={ws.description}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                    active
                      ? "bg-elevated text-ink"
                      : "text-ink-muted hover:bg-elevated/60 hover:text-ink"
                  }`}
                >
                  <FontAwesomeIcon
                    icon={ws.icon}
                    className={`text-[11px] ${active ? "text-accent" : "text-ink-muted"}`}
                  />
                  <span className="truncate">{ws.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="shrink-0 space-y-1 border-t border-hairline p-1.5">
        <TodoSection />
        <NotesSection />
        <BasketSection />
      </div>
    </nav>
  );
}
