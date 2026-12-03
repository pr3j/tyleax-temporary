import { useMemo, useState } from "react";
import type { Decision, QueueItem, Taxonomy } from "../../workspaces/Curate";
import { plural } from "./curateParts";

/** The most families the core accepts in one batch (MAX_BATCH in core/fonts/curation.py - keep the two in step). */
export const MAX_BATCH_SELECTION = 5000;

/** The ids to select for "select all": the first `max`, so a huge library can't build a batch the core would refuse. */
export function selectUpTo(ids: string[], max: number = MAX_BATCH_SELECTION): Set<string> {
  return new Set(ids.slice(0, max));
}

const buttonClass = "rounded-md border border-hairline px-2.5 py-1.5 text-[11.5px] text-ink-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";
const selectClass = "rounded border border-hairline bg-base px-2 py-1 text-[11.5px] text-ink outline-none focus:border-accent";

/**
 * Decide several families at once: tick the ones you want (the list is the current view - whatever the filter and search
 * show), pick a category and tier (or "not sure", or clear), apply. One request, all or nothing; one undo reverts it all.
 */
export function BatchPanel({
  items,
  taxonomy,
  whereIs,
  decisionOf,
  canUndo,
  canRedo,
  notice,
  onApply,
  onUndo,
  onRedo,
  onClose,
}: {
  items: QueueItem[];
  taxonomy: Taxonomy;
  /** Where a family is filed now, e.g. "01_Sans_Modern / B_Primary / Roboto", or "not decided yet". */
  whereIs: (item: QueueItem) => string;
  decisionOf: (familyId: string) => Decision | null;
  canUndo: boolean;
  canRedo: boolean;
  notice: string | null;
  /** `ids` are in list order. `decision` null clears. */
  onApply: (ids: string[], decision: Decision | null) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [categoryKey, setCategoryKey] = useState("");
  const [tierKey, setTierKey] = useState("");

  // What is ticked AND still in the list (a search can drop rows from under a tick).
  const chosen = useMemo(() => items.filter((i) => selected.has(i.id)).map((i) => i.id), [items, selected]);
  const n = chosen.length;
  const hasDecision = useMemo(() => chosen.some((id) => decisionOf(id) !== null), [chosen, decisionOf]);

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function apply(decision: Decision | null) {
    if (n === 0) return;
    onApply(chosen, decision);
    setSelected(new Set()); // applied: a second click must not apply it again
  }

  return (
    <section className="space-y-3 rounded-lg border border-hairline bg-surface p-4" data-testid="batch-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold text-ink">Decide several at once</h3>
          <p className="text-[11px] text-ink-muted">
            The list is the current view - change the filter or search above to narrow it. Nothing moves on disk until you review and apply.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={buttonClass} disabled={!canUndo} onClick={onUndo}>Undo</button>
          <button type="button" className={buttonClass} disabled={!canRedo} onClick={onRedo}>Redo</button>
          <button type="button" className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base" onClick={onClose}>
            Back to one at a time
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-ink-muted">
        <button type="button" className={buttonClass} onClick={() => setSelected(selectUpTo(items.map((i) => i.id)))} disabled={items.length === 0}>
          Select all shown
        </button>
        <button type="button" className={buttonClass} onClick={() => setSelected(new Set())} disabled={n === 0}>Select none</button>
        <span>{n} selected{items.length > MAX_BATCH_SELECTION && <> · up to {MAX_BATCH_SELECTION} at a time</>}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md bg-base p-2">
        <select aria-label="Category for the selected" value={categoryKey} onChange={(e) => setCategoryKey(e.target.value)} className={selectClass}>
          <option value="">Choose a category…</option>
          {taxonomy.categories.map((c) => (
            <option key={c.key} value={c.key}>{c.key} · {c.name}</option>
          ))}
        </select>
        <select aria-label="Tier for the selected" value={tierKey} onChange={(e) => setTierKey(e.target.value)} className={selectClass}>
          <option value="">No tier</option>
          {taxonomy.tiers.map((t) => (
            <option key={t.key} value={t.key}>{t.key} · {t.name}</option>
          ))}
        </select>
        <button
          type="button"
          className="rounded-md bg-accent px-3 py-1.5 text-[11.5px] font-medium text-base disabled:cursor-not-allowed disabled:opacity-50"
          disabled={n === 0 || categoryKey === ""}
          onClick={() => apply({ status: "decided", categoryKey, ...(tierKey ? { tierKey } : {}) })}
        >
          Set {plural(n, "family", "families")}
        </button>
        <button type="button" className={buttonClass} disabled={n === 0} onClick={() => apply({ status: "uncertain" })}>
          Mark {n} as not sure
        </button>
        <button type="button" className={buttonClass} disabled={n === 0 || !hasDecision} onClick={() => apply(null)}>
          Clear {plural(n, "decision", "decisions")}
        </button>
      </div>

      {notice && <p role="status" className="text-[11.5px] text-success">{notice}</p>}

      {items.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-ink-muted">Nothing in this view - change the filter or search above.</p>
      ) : (
        <ul className="max-h-[55vh] divide-y divide-hairline overflow-auto rounded-md border border-hairline">
          {items.map((item) => (
            <li key={item.id} data-testid={`batch-row-${item.id}`} className="flex items-center gap-3 px-3 py-1.5 text-[12px]">
              <input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
              <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
              <span className="shrink-0 text-[11px] text-ink-muted">{item.fontCount} {item.fontCount === 1 ? "style" : "styles"}</span>
              <span className="w-[46%] shrink-0 truncate text-right text-[11px] text-ink-muted">{whereIs(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
