import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faSliders, faXmark } from "@fortawesome/free-solid-svg-icons";
import { useSelection } from "../../core/SelectionContext";

/**
 * Part 3's layout is five persistent regions: sidebar, toolbar, canvas,
 * inspector, status bar. Stage 1 shipped this as a permanent placeholder;
 * Stage 2's object model gives it real content for the first time - click
 * a library on the Dashboard and its properties appear here.
 */
export function RightInspector() {
  const { selected, select } = useSelection();

  return (
    <aside className="flex w-64 shrink-0 flex-col border-l border-hairline bg-surface">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-hairline px-3.5">
        <span className="text-[12px] font-semibold text-ink">Inspector</span>
        {selected && (
          <button
            onClick={() => select(null)}
            className="flex h-5 w-5 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-ink"
            title="Deselect"
          >
            <FontAwesomeIcon icon={faXmark} className="text-[11px]" />
          </button>
        )}
      </div>

      {!selected ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
          <FontAwesomeIcon icon={faSliders} className="text-ink-muted/50" />
          <p className="text-[11px] leading-relaxed text-ink-muted">
            Select a font, project, or item to see its properties here.
          </p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3.5 py-3">
          <div className="mb-3">
            <span className="rounded bg-elevated px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-ink-muted">
              {selected.type}
            </span>
            <h3 className="mt-1.5 truncate text-[13px] font-semibold text-ink">
              {selected.displayName}
            </h3>
          </div>
          <dl className="space-y-2.5">
            {selected.properties.map((prop) => (
              <div key={prop.label}>
                <dt className="text-[10px] uppercase tracking-wide text-ink-muted">{prop.label}</dt>
                <dd
                  className={`mt-0.5 break-words text-[12px] text-ink ${prop.mono ? "font-mono" : ""}`}
                >
                  {prop.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </aside>
  );
}
