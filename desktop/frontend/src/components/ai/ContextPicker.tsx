import { useEffect, useState } from "react";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { CONTEXT_TYPE_LABELS, type ContextItemRef, type ContextSources } from "../../core/aiTypes";

interface Props {
  selected: ContextItemRef[];
  onChange: (selected: ContextItemRef[]) => void;
}

const SOURCE_KEYS: { key: keyof ContextSources; type: ContextItemRef["type"] }[] = [
  { key: "fonts", type: "font" },
  { key: "projects", type: "project" },
  { key: "moodboards", type: "moodboard" },
  { key: "brandSystems", type: "brand_system" },
  { key: "comparisons", type: "comparison" },
  { key: "templates", type: "template" },
  { key: "journal", type: "journal" },
];

/**
 * Part 10: "Instead of sending everything, Tyleax allows users to build
 * context manually... Only those items are sent." Nothing here is
 * selected by default - every item a person wants included is a
 * deliberate checkbox, not an opt-out.
 */
export function ContextPicker({ selected, onChange }: Props) {
  const [sources, setSources] = useState<ContextSources | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    callCore<ContextSources>("ai.getContextSources")
      .then((r) => {
        if (alive) setSources(r);
      })
      .catch((err) => {
        if (alive) setLoadError(describeError(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  function isSelected(type: ContextItemRef["type"], id: string) {
    return selected.some((s) => s.type === type && s.id === id);
  }

  function toggle(type: ContextItemRef["type"], id: string) {
    if (isSelected(type, id)) {
      onChange(selected.filter((s) => !(s.type === type && s.id === id)));
    } else {
      onChange([...selected, { type, id }]);
    }
  }

  if (loadError) {
    return (
      <p role="status" className="rounded-md border border-hairline bg-elevated px-3 py-2 text-[11px] text-ink-muted">
        Could not load what you can include in this message: {loadError}
      </p>
    );
  }
  if (!sources) return null;

  return (
    <div className="rounded-md border border-hairline bg-elevated">
      <button
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center justify-between px-3 py-2 text-[11px] text-ink-muted"
      >
        <span>
          Context {selected.length > 0 && <span className="text-accent">({selected.length} selected)</span>}
        </span>
        <span>{expanded ? "Hide" : "Choose what to include"}</span>
      </button>
      {expanded && (
        <div className="max-h-56 space-y-2 overflow-y-auto border-t border-hairline p-3">
          {SOURCE_KEYS.map(({ key, type }) => {
            const items = sources[key];
            if (!items || items.length === 0) return null;
            return (
              <div key={key}>
                <p className="mb-1 text-[10px] font-medium uppercase text-ink-muted">{CONTEXT_TYPE_LABELS[type]}</p>
                <div className="space-y-0.5">
                  {items.slice(0, 30).map((item) => (
                    <label key={item.id} className="flex items-center gap-2 text-[12px] text-ink">
                      <input type="checkbox" checked={isSelected(type, item.id)} onChange={() => toggle(type, item.id)} />
                      <span className="truncate">{item.label}</span>
                    </label>
                  ))}
                </div>
                {items.length > 30 && (
                  <p className="mt-1 text-[10px] text-ink-muted">Showing the first 30 of {items.length}.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
