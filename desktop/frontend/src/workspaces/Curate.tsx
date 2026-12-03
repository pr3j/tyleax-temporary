import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faArrowRight, faCheck, faGear, faPlus, faRotateLeft, faRotateRight, faTrash, faXmark } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../core/client";
import { describeError } from "../core/describeError";
import { getSetting, useSettings } from "../core/useSettings";
import { BatchPanel } from "../components/curate/BatchPanel";
import { ComparePanel } from "../components/curate/ComparePanel";
import { ENGLISH_PARAGRAPH, ENGLISH_SAMPLE, FaceText, closestToRegular, destinationOf, plural } from "../components/curate/curateParts";

/* ──────────────────────────────────────────────────────────────────────────
 * Curate by hand - "FontFlow Studio inside Tyleax".
 *
 * One font family at a time, with a live auto-cycling preview. Stage A: press
 * a category key. Stage B: press a tier key. Every decision is saved the
 * moment it is made (curation.set); nothing moves on disk until the person
 * reviews and applies a plan in the Organize tab.
 * ────────────────────────────────────────────────────────────────────────── */

interface Category {
  key: string;
  name: string;
  folder: string;
  color: string;
  suggest?: { engine: string[]; languages: string[] };
}
interface Tier {
  key: string;
  name: string;
  folder: string;
}
export interface Taxonomy {
  categories: Category[];
  tiers: Tier[];
  uncertainFolder: string;
}
export interface Decision {
  status: "decided" | "uncertain";
  categoryKey?: string | null;
  tierKey?: string | null;
}
type Filter = "undecided" | "uncertain" | "decided" | "all";
export interface QueueItem {
  id: string;
  name: string;
  fontCount: number;
  status: "undecided" | "decided" | "uncertain";
  categoryKey: string | null;
  tierKey: string | null;
}
interface Counts {
  total: number;
  decided: number;
  uncertain: number;
  undecided: number;
}
export interface FamilyFont {
  id: string;
  styleName: string | null;
  weight: number;
  isItalic: boolean;
  fileName: string;
  format: string;
  filePath: string;
}
interface FamilyDetail {
  id: string;
  name: string;
  fonts: FamilyFont[];
  engine: { category: string; language: string | null; categoryName: string };
  suggestedCategoryKey: string | null;
  decision: Decision | null;
}
interface Change {
  familyId: string;
  before: Decision | null;
  after: Decision | null;
}
/** One undo step: a single family, or a whole batch that is undone (and redone) together. */
interface HistoryEntry {
  changes: Change[];
}
type PreviewMode = "normal" | "weight" | "logo" | "persian";

const EMPTY_COUNTS: Counts = { total: 0, decided: 0, uncertain: 0, undecided: 0 };

const PERSIAN_SAMPLE = ["طراحی تایپوگرافی حرفه‌ای", "نیازمند دقت و توجه به جزئیات است", "ابجد هوز حطی کلمن سعفص قرشت ثخذ ضظغ", "۰۱۲۳۴۵۶۷۸۹"];
const PERSIAN_PARAGRAPH = "فونت‌های خوب باید در تمام اندازه‌ها و بسترها به خوبی کار کنند.";
const HEADLINE_SAMPLE = "Breaking Headlines Daily";
const MICROCOPY_SAMPLE = "Button · Link · Metadata · 12:34 PM · Settings · Help";

const DEFAULT_SPEED = 1000; // FontFlow's default_cycle_speed
const MIN_SPEED = 200;
const MAX_SPEED = 3000;
const SPEED_STEP = 200;

const CATEGORY_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
const TIER_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

function decisionFromItem(item: QueueItem): Decision | null {
  if (item.status === "undecided") return null;
  return { status: item.status, categoryKey: item.categoryKey, tierKey: item.tierKey };
}

function statusOf(item: QueueItem, local: Record<string, Decision | null>): "undecided" | "decided" | "uncertain" {
  const d = item.id in local ? local[item.id] : decisionFromItem(item);
  return d ? d.status : "undecided";
}

/** The next family to show after `from`: the next one still waiting for a decision
 * that has not been dealt with in this session (wrapping round to the start, so a
 * family you went back over is not lost). Returns -1 when nothing is left. In the
 * "decided"/"all" views there is nothing to wait for, so it is simply the next row. */
function findNext(queue: QueueItem[], from: number, local: Record<string, Decision | null>, seen: Set<string>, filter: Filter): number {
  if (filter === "decided" || filter === "all") return from + 1 < queue.length ? from + 1 : -1;
  const n = queue.length;
  for (let step = 1; step < n; step++) {
    const i = (from + step) % n;
    const item = queue[i];
    if (statusOf(item, local) !== "decided" && !seen.has(item.id)) return i;
  }
  return -1;
}

/** The settings key behind the "Move files as I go" switch (off unless "1"). */
const MOVE_SETTING = "ui.curate.moveAsYouGo";

const MOVE_CONFIRMATION =
  "Move files as you decide?\n\n" +
  "Each time you file a family, Tyleax will move that family's files straight away into its folder, without the reviewed plan in the Organizer. " +
  "Nothing is ever deleted or overwritten, and Undo (Ctrl+Z) moves the files back. Decisions made with Batch are never moved this way.";

interface MoveResult {
  moved: { fontId: string; from: string; to: string; transactionId: string }[];
  skipped: { from: string; to: string; reason: string }[];
  unplaced: { from: string; to: string; reason: string }[];
  leftInPlace: string[];
}

/** What the person should be told after a family's files were (or were not) moved. */
function describeMove(
  taxonomy: Taxonomy | null,
  familyId: string,
  name: string,
  decision: Decision | null,
  result: MoveResult,
): { tone: "ok" | "warn"; text: string } {
  const problems: string[] = [];
  if (result.unplaced.length > 0) {
    problems.push(`${plural(result.unplaced.length, "file was", "files were")} not moved: ${result.unplaced[0].reason}.`);
  }
  if (result.skipped.length > 0) {
    problems.push(`${plural(result.skipped.length, "file", "files")} could not be moved right now: ${result.skipped[0].reason}.`);
  }
  if (result.leftInPlace.includes(familyId)) {
    problems.push("its files stayed where they are because the decision has no usable category.");
  }
  if (problems.length > 0) return { tone: "warn", text: `${name} is filed, but ${problems.join(" ")}` };
  if (result.moved.length === 0) return { tone: "ok", text: `${name} is already in the right place.` };
  const where = destinationOf(taxonomy, decision, name) ?? "its folder";
  return { tone: "ok", text: `Moved ${name} (${plural(result.moved.length, "file", "files")}) to ${where}. Ctrl+Z moves them back.` };
}

/** One line saying what a batch did, e.g. "Set 3 families to Sans Serif - Modern · Primary - Professional.". */
function describeBatch(taxonomy: Taxonomy | null, count: number, decision: Decision | null): string {
  const families = `${count} ${count === 1 ? "family" : "families"}`;
  if (!decision) return `Cleared the decision of ${families}.`;
  if (decision.status === "uncertain") return `Marked ${families} as not sure.`;
  const category = taxonomy?.categories.find((c) => c.key === decision.categoryKey)?.name ?? decision.categoryKey;
  const tier = decision.tierKey ? taxonomy?.tiers.find((t) => t.key === decision.tierKey)?.name ?? decision.tierKey : null;
  return `Set ${families} to ${category}${tier ? ` · ${tier}` : ""}.`;
}

function KeyBadge({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[18px] items-center justify-center rounded border border-hairline bg-base px-1 font-mono text-[10.5px] text-ink">
      {children}
    </kbd>
  );
}

/* ── Taxonomy editor ─────────────────────────────────────────────────────── */

function TaxonomyEditor({
  taxonomy,
  onClose,
  onSaved,
}: {
  taxonomy: Taxonomy;
  onClose: () => void;
  onSaved: (t: Taxonomy) => void;
}) {
  const [draft, setDraft] = useState<Taxonomy>(() => JSON.parse(JSON.stringify(taxonomy)));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const inputClass = "rounded border border-hairline bg-base px-2 py-1 text-[11.5px] text-ink outline-none focus:border-accent";

  function updateCategory(i: number, change: Partial<Category>) {
    setDraft((d) => ({ ...d, categories: d.categories.map((c, j) => (j === i ? { ...c, ...change } : c)) }));
  }
  function updateTier(i: number, change: Partial<Tier>) {
    setDraft((d) => ({ ...d, tiers: d.tiers.map((t, j) => (j === i ? { ...t, ...change } : t)) }));
  }
  function addCategory() {
    setDraft((d) => {
      const free = CATEGORY_KEYS.find((k) => !d.categories.some((c) => c.key === k));
      if (!free) return d;
      return {
        ...d,
        categories: [...d.categories, { key: free, name: "New category", folder: `New_Category_${free}`, color: "#888888", suggest: { engine: [], languages: [] } }],
      };
    });
  }
  function addTier() {
    setDraft((d) => {
      const free = TIER_KEYS.find((k) => !d.tiers.some((t) => t.key === k));
      if (!free) return d;
      return { ...d, tiers: [...d.tiers, { key: free, name: "New tier", folder: `New_Tier_${free}` }] };
    });
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const saved = await callCore<Taxonomy>("curation.setTaxonomy", { taxonomy: draft });
      onSaved(saved);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    setSaving(true);
    setError(null);
    try {
      const saved = await callCore<Taxonomy>("curation.resetTaxonomy", {});
      onSaved(saved);
    } catch (err) {
      setError(describeError(err));
      setConfirmReset(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" role="dialog" aria-label="Edit categories and tiers">
      <div className="max-h-full w-full max-w-3xl overflow-y-auto rounded-lg border border-hairline bg-surface p-5 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[14px] font-semibold text-ink">Categories &amp; tiers</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>
        <p className="mb-3 text-[11px] text-ink-muted">
          The category and tier names become real folder names. Keys are the keyboard shortcuts (categories 1-9 then 0; tiers 1-9). You can’t remove a
          category or tier that families are already filed under.
        </p>

        {error && (
          <div role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {error}
          </div>
        )}

        <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Categories</p>
        <div className="mb-2 space-y-1.5">
          {draft.categories.map((c, i) => (
            <div key={i} className="flex items-center gap-2" data-testid="category-row">
              <select aria-label={`Category ${i + 1} key`} value={c.key} onChange={(e) => updateCategory(i, { key: e.target.value })} className={`${inputClass} w-14`}>
                {CATEGORY_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <input aria-label={`Category ${i + 1} name`} value={c.name} onChange={(e) => updateCategory(i, { name: e.target.value })} className={`${inputClass} min-w-0 flex-1`} />
              <input aria-label={`Category ${i + 1} folder`} value={c.folder} onChange={(e) => updateCategory(i, { folder: e.target.value })} className={`${inputClass} min-w-0 flex-1 font-mono`} />
              <input aria-label={`Category ${i + 1} color`} type="color" value={c.color} onChange={(e) => updateCategory(i, { color: e.target.value })} className="h-7 w-9 rounded border border-hairline bg-base" />
              <button
                type="button"
                aria-label={`Remove category ${i + 1}`}
                onClick={() => setDraft((d) => ({ ...d, categories: d.categories.filter((_, j) => j !== i) }))}
                className="text-ink-muted hover:text-danger"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[11px]" />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={addCategory}
          disabled={draft.categories.length >= CATEGORY_KEYS.length}
          className="mb-4 flex items-center gap-1.5 text-[11.5px] text-accent disabled:opacity-40"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[10px]" /> Add category
        </button>

        <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Tiers</p>
        <div className="mb-2 space-y-1.5">
          {draft.tiers.map((t, i) => (
            <div key={i} className="flex items-center gap-2" data-testid="tier-row">
              <select aria-label={`Tier ${i + 1} key`} value={t.key} onChange={(e) => updateTier(i, { key: e.target.value })} className={`${inputClass} w-14`}>
                {TIER_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <input aria-label={`Tier ${i + 1} name`} value={t.name} onChange={(e) => updateTier(i, { name: e.target.value })} className={`${inputClass} min-w-0 flex-1`} />
              <input aria-label={`Tier ${i + 1} folder`} value={t.folder} onChange={(e) => updateTier(i, { folder: e.target.value })} className={`${inputClass} min-w-0 flex-1 font-mono`} />
              <button
                type="button"
                aria-label={`Remove tier ${i + 1}`}
                onClick={() => setDraft((d) => ({ ...d, tiers: d.tiers.filter((_, j) => j !== i) }))}
                className="text-ink-muted hover:text-danger"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[11px]" />
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={addTier}
          disabled={draft.tiers.length >= TIER_KEYS.length}
          className="mb-4 flex items-center gap-1.5 text-[11.5px] text-accent disabled:opacity-40"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[10px]" /> Add tier
        </button>

        <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">“Not sure” folder</p>
        <input
          aria-label="Uncertain folder"
          value={draft.uncertainFolder}
          onChange={(e) => setDraft((d) => ({ ...d, uncertainFolder: e.target.value }))}
          className={`${inputClass} mb-4 w-64 font-mono`}
        />

        <div className="flex items-center justify-between gap-3 border-t border-hairline pt-3">
          {confirmReset ? (
            <span className="flex items-center gap-2 text-[11.5px] text-ink-muted">
              Replace everything with FontFlow’s original 10 categories and 5 tiers?
              <button type="button" onClick={reset} disabled={saving} className="rounded border border-danger/40 px-2 py-0.5 text-danger">
                Yes, reset
              </button>
              <button type="button" onClick={() => setConfirmReset(false)} className="text-ink-muted hover:text-ink">
                No
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmReset(true)} className="text-[11.5px] text-ink-muted hover:text-ink">
              Reset to FontFlow defaults
            </button>
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink">
              Cancel
            </button>
            <button type="button" onClick={save} disabled={saving} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50">
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── The screen ──────────────────────────────────────────────────────────── */

export function Curate({
  libraryId,
  active = true,
  onReview,
}: {
  libraryId: string | null;
  /** False while another tab is showing: keyboard shortcuts must not fire then. */
  active?: boolean;
  onReview: () => void;
}) {
  const [taxonomy, setTaxonomy] = useState<Taxonomy | null>(null);
  const [filter, setFilter] = useState<Filter>("undecided");
  const [queryText, setQueryText] = useState("");
  const [query, setQuery] = useState("");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [counts, setCounts] = useState<Counts>(EMPTY_COUNTS);
  const [perCategory, setPerCategory] = useState<Record<string, number>>({});
  const [index, setIndex] = useState(0);
  const [detail, setDetail] = useState<FamilyDetail | null>(null);
  const [local, setLocal] = useState<Record<string, Decision | null>>({});
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [pendingCategory, setPendingCategory] = useState<string | null>(null); // set = stage B
  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);
  const [mode, setMode] = useState<PreviewMode>("normal");
  const [logoText, setLogoText] = useState("PARSEGAN");
  const [logoPersian, setLogoPersian] = useState("پارسگان");
  const [styleIndex, setStyleIndex] = useState(0);
  const [speed, setSpeed] = useState(DEFAULT_SPEED);
  const [editorOpen, setEditorOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const { settings, set: setSetting } = useSettings();
  const moveAsYouGo = getSetting(settings, MOVE_SETTING, "0") === "1";
  const [moveNotice, setMoveNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  /** The Time Machine transactions of the files moved for each history entry, so Undo can put exactly those back. */
  const movesByEntry = useRef(new Map<HistoryEntry, string[]>());
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const detailCache = useRef(new Map<string, FamilyDetail>());
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const requestId = useRef(0);

  const current: QueueItem | undefined = queue[index];

  // ── Loading ──────────────────────────────────────────────────────────────

  useEffect(() => {
    callCore<Taxonomy>("curation.getTaxonomy", {})
      .then(setTaxonomy)
      .catch((err) => setError(describeError(err)));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setQuery(queryText.trim()), 250);
    return () => clearTimeout(t);
  }, [queryText]);

  const refreshSummary = useCallback(async () => {
    if (!libraryId) return;
    try {
      const s = await callCore<{ counts: Counts; perCategory: Record<string, number> }>("curation.summary", { libraryId });
      setCounts(s.counts);
      setPerCategory(s.perCategory);
    } catch (err) {
      setError(describeError(err));
    }
  }, [libraryId]);

  // The queue is loaded once per (library, filter, search) and then kept STATIC for the
  // session: deciding a family does not make it vanish from under the cursor.
  useEffect(() => {
    if (!libraryId) return;
    const mine = ++requestId.current;
    setQueueLoading(true);
    setError(null);
    callCore<{ items: QueueItem[]; counts: Counts }>("curation.list", { libraryId, filter, query })
      .then((r) => {
        if (mine !== requestId.current) return;
        setQueue(r.items);
        setCounts(r.counts);
        setIndex(0);
        setLocal({});
        setSeen(new Set());
        setUndoStack([]);
        setRedoStack([]);
        detailCache.current.clear();
      })
      .catch((err) => {
        if (mine === requestId.current) setError(describeError(err));
      })
      .finally(() => {
        if (mine === requestId.current) setQueueLoading(false);
      });
    void refreshSummary();
  }, [libraryId, filter, query, refreshSummary]);

  // The family on screen: its styles, the engine's opinion, any decision already made.
  const currentId = current?.id ?? null;
  useEffect(() => {
    setPendingCategory(null);
    setStyleIndex(0);
    if (!currentId) {
      setDetail(null);
      return;
    }
    let alive = true;
    const cached = detailCache.current.get(currentId);
    if (cached) {
      setDetail(cached);
    } else {
      setDetail(null);
      callCore<FamilyDetail>("curation.family", { familyId: currentId })
        .then((d) => {
          detailCache.current.set(currentId, d);
          if (alive) setDetail(d);
        })
        .catch((err) => {
          if (alive) setError(describeError(err));
        });
    }
    // Warm up the next family so pressing a key shows it at once.
    const nextIndex = findNext(queue, index, local, seen, filter);
    const next = nextIndex >= 0 ? queue[nextIndex] : undefined;
    if (next && next.id !== currentId && !detailCache.current.has(next.id)) {
      callCore<FamilyDetail>("curation.family", { familyId: next.id })
        .then((d) => detailCache.current.set(next.id, d))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId]);

  // Auto-cycle through the family's styles.
  const fonts = detail && detail.id === currentId ? detail.fonts : [];
  useEffect(() => {
    if (!active || mode === "weight" || fonts.length < 2) return;
    const t = setInterval(() => setStyleIndex((i) => (i + 1) % fonts.length), speed);
    return () => clearInterval(t);
  }, [active, mode, fonts.length, speed, currentId]);

  // ── Decisions ────────────────────────────────────────────────────────────

  const decisionOf = useCallback(
    (familyId: string): Decision | null => {
      if (familyId in local) return local[familyId];
      const item = queue.find((q) => q.id === familyId);
      return item ? decisionFromItem(item) : null;
    },
    [local, queue],
  );

  /** Saves in the background, strictly in order, so quick key presses never overtake each other. `forward` saves each
   * change's `after` (a decision, a redo); otherwise its `before` (an undo). One change goes as `curation.set`; several as
   * ONE `curation.setMany`, which the core applies all-or-nothing - so if it is refused, every one of them rolls back.
   * With `moveFor` (move-as-you-go) the family's files are moved once the decision is saved, and the transactions are
   * kept under that history entry; with `undoMovesOf` the files that entry moved are put back once the decision is.
   * A failed MOVE never rolls the decision back (it is saved); it is reported instead. */
  function persist(
    changes: Change[],
    direction: "forward" | "back",
    entry: HistoryEntry | null,
    opts: { moveFor?: HistoryEntry; undoMovesOf?: HistoryEntry } = {},
  ) {
    const target = (c: Change) => (direction === "forward" ? c.after : c.before);
    const rollback = (c: Change) => (direction === "forward" ? c.before : c.after);
    saveChain.current = saveChain.current.then(async () => {
      try {
        if (changes.length === 1) await callCore("curation.set", { familyId: changes[0].familyId, decision: target(changes[0]) });
        else await callCore("curation.setMany", { decisions: changes.map((c) => ({ familyId: c.familyId, decision: target(c) })) });
        void refreshSummary();
      } catch (err) {
        setError(`That decision could not be saved: ${describeError(err)}`);
        setBatchNotice(null);
        setLocal((l) => ({ ...l, ...Object.fromEntries(changes.map((c) => [c.familyId, rollback(c)])) }));
        if (entry) setUndoStack((s) => s.filter((e) => e !== entry));
        if (changes.length === 1) {
          const back = queue.findIndex((q) => q.id === changes[0].familyId);
          if (back >= 0) setIndex(back);
        }
        return;
      }
      if (opts.moveFor) await moveFiles(changes[0], opts.moveFor);
      if (opts.undoMovesOf) await undoMoves(opts.undoMovesOf);
    });
  }

  async function moveFiles(change: Change, entry: HistoryEntry) {
    const item = queue.find((q) => q.id === change.familyId);
    try {
      const result = await callCore<MoveResult>("organizer.moveFamilies", { libraryId, familyIds: [change.familyId], confirm: true });
      movesByEntry.current.set(entry, result.moved.map((m) => m.transactionId));
      setMoveNotice(describeMove(taxonomy, change.familyId, item?.name ?? change.familyId, change.after, result));
    } catch (err) {
      setError(`The decision is saved, but its files could not be moved: ${describeError(err)}`);
    }
  }

  async function undoMoves(entry: HistoryEntry) {
    const ids = movesByEntry.current.get(entry) ?? [];
    movesByEntry.current.delete(entry);
    const failures: string[] = [];
    for (const id of [...ids].reverse()) {
      try {
        await callCore("timemachine.undo", { id });
      } catch (err) {
        failures.push(describeError(err));
      }
    }
    if (failures.length > 0) {
      setError(`The decision was undone, but ${plural(failures.length, "file", "files")} could not be moved back: ${failures[0]} Use Time Machine to put them back.`);
    } else if (ids.length > 0) {
      setMoveNotice({ tone: "ok", text: "Moved the files back." });
    }
  }

  function toggleMoveAsYouGo(on: boolean) {
    if (on && !window.confirm(MOVE_CONFIRMATION)) return;
    void setSetting(MOVE_SETTING, on ? "1" : "0");
  }

  function commit(familyId: string, decision: Decision | null, opts: { record?: boolean; advance?: boolean } = {}) {
    const { record = true, advance = true } = opts;
    const change: Change = { familyId, before: decisionOf(familyId), after: decision };
    const nextLocal = { ...local, [familyId]: decision };
    const nextSeen = new Set(seen);
    if (decision) nextSeen.add(familyId);
    setError(null);
    setLocal(nextLocal);
    setSeen(nextSeen);
    const entry: HistoryEntry | null = record ? { changes: [change] } : null;
    if (entry) {
      setUndoStack((s) => [...s, entry]);
      setRedoStack([]);
    }
    setMoveNotice(null);
    persist([change], "forward", entry, entry && moveAsYouGo && decision ? { moveFor: entry } : {});
    if (advance) {
      const next = findNext(queue, index, nextLocal, nextSeen, filter);
      setIndex(next >= 0 ? next : queue.length);
    }
  }

  /** Decides several families at once (the batch list): one undo step, one saved request. */
  function commitMany(familyIds: string[], decision: Decision | null) {
    if (familyIds.length === 0) return;
    const changes: Change[] = familyIds.map((familyId) => ({ familyId, before: decisionOf(familyId), after: decision }));
    const entry: HistoryEntry = { changes };
    setError(null);
    setLocal((l) => ({ ...l, ...Object.fromEntries(changes.map((c) => [c.familyId, decision])) }));
    if (decision) setSeen((s) => new Set([...s, ...familyIds]));
    setUndoStack((s) => [...s, entry]);
    setRedoStack([]);
    setMoveNotice(null);
    setBatchNotice(
      describeBatch(taxonomy, familyIds.length, decision) +
        (moveAsYouGo && decision ? " Files are not moved for a batch - apply it from the Organizer." : ""),
    );
    persist(changes, "forward", entry);
  }

  function goTo(familyId: string) {
    const i = queue.findIndex((q) => q.id === familyId);
    if (i >= 0) setIndex(i);
  }

  function undo() {
    const entry = undoStack[undoStack.length - 1];
    if (!entry) return;
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, entry]);
    setLocal((l) => ({ ...l, ...Object.fromEntries(entry.changes.map((c) => [c.familyId, c.before])) }));
    setSeen((s) => {
      const n = new Set(s);
      for (const c of entry.changes) n.delete(c.familyId);
      return n;
    });
    setBatchNotice(entry.changes.length > 1 ? `Undid the change to ${entry.changes.length} families.` : null);
    persist(entry.changes, "back", null, entry.changes.length === 1 ? { undoMovesOf: entry } : {});
    if (!batchOpen) goTo(entry.changes[0].familyId);
  }

  function redo() {
    const entry = redoStack[redoStack.length - 1];
    if (!entry) return;
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, entry]);
    setLocal((l) => ({ ...l, ...Object.fromEntries(entry.changes.map((c) => [c.familyId, c.after])) }));
    setSeen((s) => new Set([...s, ...entry.changes.filter((c) => c.after).map((c) => c.familyId)]));
    setBatchNotice(entry.changes.length > 1 ? `Redid the change to ${entry.changes.length} families.` : null);
    persist(entry.changes, "forward", null, entry.changes.length === 1 && moveAsYouGo && entry.changes[0].after ? { moveFor: entry } : {});
    if (!batchOpen) goTo(entry.changes[0].familyId);
  }

  /** Back from the batch list to the one-at-a-time card - on a family that still needs a decision. */
  function closeBatch() {
    setBatchOpen(false);
    setBatchNotice(null);
    if (filter === "decided" || filter === "all") return;
    const waiting = queue.findIndex((q) => statusOf(q, local) !== "decided" && !seen.has(q.id));
    setIndex(waiting >= 0 ? waiting : queue.length);
  }

  function skip() {
    if (!current) return;
    const nextSeen = new Set(seen).add(current.id);
    setSeen(nextSeen);
    const next = findNext(queue, index, local, nextSeen, filter);
    setIndex(next >= 0 ? next : queue.length);
  }

  function chooseCategory(key: string) {
    if (!current || !taxonomy?.categories.some((c) => c.key === key)) return;
    setPendingCategory(key);
  }

  function chooseTier(tierKey: string | null) {
    if (!current || !pendingCategory) return;
    commit(current.id, { status: "decided", categoryKey: pendingCategory, ...(tierKey ? { tierKey } : {}) });
  }

  function markUncertain() {
    if (!current) return;
    commit(current.id, { status: "uncertain" });
  }

  function clearDecision() {
    if (!current) return;
    commit(current.id, null, { advance: false });
  }

  function acceptSuggestion() {
    const key = detail && detail.id === currentId ? detail.suggestedCategoryKey : null;
    if (key) chooseCategory(key);
  }

  function startOver() {
    setSeen(new Set());
    const first = queue.findIndex((q) => statusOf(q, local) !== "decided");
    setIndex(first >= 0 ? first : 0);
  }

  // ── Keyboard ─────────────────────────────────────────────────────────────

  function onKey(e: KeyboardEvent) {
    if (!active || editorOpen) return;
    const target = e.target as HTMLElement | null;
    if (target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable)) return;
    if (e.altKey || e.metaKey) return;

    const key = e.key;
    if (e.ctrlKey) {
      const lower = key.toLowerCase();
      if (lower === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (lower === "y" || (lower === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
      return;
    }
    if (batchOpen) return; // the batch list has its own buttons; a stray number key must not decide a family behind it

    if (key === "ArrowLeft") {
      e.preventDefault();
      setIndex((i) => Math.max(0, Math.min(i, queue.length) - 1));
      return;
    }
    if (key === "ArrowRight") {
      e.preventDefault();
      setIndex((i) => Math.min(queue.length - 1, i + 1));
      return;
    }
    if (key === "[") {
      setSpeed((s) => Math.min(MAX_SPEED, s + SPEED_STEP)); // slower
      return;
    }
    if (key === "]") {
      setSpeed((s) => Math.max(MIN_SPEED, s - SPEED_STEP)); // faster
      return;
    }
    if (!current) return;

    const lower = key.length === 1 ? key.toLowerCase() : key;
    if (lower === "w" || lower === "l" || lower === "p") {
      const wanted: PreviewMode = lower === "w" ? "weight" : lower === "l" ? "logo" : "persian";
      setMode((m) => (m === wanted ? "normal" : wanted));
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      if (fonts.length > 0) {
        e.preventDefault();
        const step = key === "ArrowDown" ? 1 : -1;
        setStyleIndex((i) => (i + step + fonts.length) % fonts.length);
      }
      return;
    }
    if (key === " ") {
      e.preventDefault();
      skip();
      return;
    }
    if (key === "/") {
      e.preventDefault();
      markUncertain();
      return;
    }
    if (key === "Escape") {
      if (pendingCategory) setPendingCategory(null);
      return;
    }
    if (key === "Enter") {
      e.preventDefault();
      if (pendingCategory) chooseTier(null);
      else acceptSuggestion();
      return;
    }
    if (pendingCategory) {
      if (taxonomy?.tiers.some((t) => t.key === key)) chooseTier(key);
    } else if (taxonomy?.categories.some((c) => c.key === key)) {
      chooseCategory(key);
    }
  }
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // ── Derived ──────────────────────────────────────────────────────────────

  const currentDecision = current ? decisionOf(current.id) : null;
  const detailReady = detail !== null && detail.id === currentId;
  const suggestedKey = detailReady ? detail.suggestedCategoryKey : null;
  const suggestedCategory = taxonomy?.categories.find((c) => c.key === suggestedKey) ?? null;
  const pendingCategoryDef = taxonomy?.categories.find((c) => c.key === pendingCategory) ?? null;
  const destination = current
    ? destinationOf(taxonomy, currentDecision, current.name)
    : null;
  const pendingDestination = current && pendingCategoryDef ? `${pendingCategoryDef.folder} / … / ${current.name}` : null;
  const progress = counts.total > 0 ? Math.round((counts.decided / counts.total) * 100) : 0;
  const waitingInQueue = useMemo(() => queue.filter((q) => statusOf(q, local) !== "decided").length, [queue, local]);

  const style = fonts.length > 0 ? fonts[styleIndex % fonts.length] : null;
  const heaviest = fonts.length > 0 ? fonts.reduce((a, f) => (f.weight > a.weight ? f : a), fonts[0]) : null;
  const lightest = fonts.length > 0 ? fonts.reduce((a, f) => (f.weight < a.weight ? f : a), fonts[0]) : null;
  const regular = fonts.length > 0 ? closestToRegular(fonts) : null;

  if (!libraryId) {
    return <p className="rounded-md border border-hairline bg-surface p-4 text-[12px] text-ink-muted">Pick a library first.</p>;
  }

  const noFocus = (e: React.MouseEvent) => e.preventDefault(); // keep keyboard focus off the buttons so Space/Enter never "click" them

  return (
    <div className="space-y-4" data-testid="curate">
      {/* Header: progress, filter, search */}
      <section className="rounded-lg border border-hairline bg-surface p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[13px] font-semibold text-ink">Curate by hand</h2>
            <p className="text-[11px] text-ink-muted">
              One family at a time - you decide where it goes. Every choice is saved the moment you make it; nothing moves on disk until you review and apply.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11.5px] text-ink-muted" title="Move each family's files into its folder the moment you decide - Undo moves them back">
              <input type="checkbox" checked={moveAsYouGo} disabled={!libraryId} onChange={(e) => toggleMoveAsYouGo(e.target.checked)} />
              Move files as I go
            </label>
            <button
              type="button"
              onClick={() => (batchOpen ? closeBatch() : setBatchOpen(true))}
              disabled={!taxonomy}
              aria-pressed={batchOpen}
              className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11.5px] disabled:opacity-50 ${batchOpen ? "border-accent text-ink" : "border-hairline text-ink-muted hover:text-ink"}`}
            >
              Batch
            </button>
            <button
              type="button"
              onClick={() => setEditorOpen(true)}
              disabled={!taxonomy}
              className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1.5 text-[11.5px] text-ink-muted hover:text-ink disabled:opacity-50"
            >
              <FontAwesomeIcon icon={faGear} className="text-[10px]" /> Categories &amp; tiers
            </button>
            <button
              type="button"
              onClick={onReview}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
            >
              Review &amp; apply my decisions <FontAwesomeIcon icon={faArrowRight} className="text-[10px]" />
            </button>
          </div>
        </div>

        <div className="mb-2 h-1.5 overflow-hidden rounded bg-base" aria-hidden>
          <div className="h-full rounded bg-accent transition-[width]" style={{ width: `${progress}%` }} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-ink-muted">
          <span data-testid="progress-text">
            {counts.decided} of {counts.total} decided
            {counts.uncertain > 0 && <> · {counts.uncertain} not sure</>}
          </span>
          <div className="flex items-center gap-2">
            <select
              aria-label="Show"
              value={filter}
              onChange={(e) => setFilter(e.target.value as Filter)}
              className="rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
            >
              <option value="undecided">Not decided yet</option>
              <option value="uncertain">Marked “not sure”</option>
              <option value="decided">Already decided</option>
              <option value="all">Everything</option>
            </select>
            <input
              aria-label="Search families"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search families…"
              className="w-44 rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
            />
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      {moveNotice && (
        <p
          role="status"
          data-testid="move-notice"
          className={`rounded-md border p-2.5 text-[12px] ${moveNotice.tone === "warn" ? "border-warning/30 bg-warning/10 text-warning" : "border-hairline bg-surface text-ink-muted"}`}
        >
          {moveNotice.text}
        </p>
      )}

      {/* Empty / done states */}
      {!batchOpen && queue.length === 0 && !queueLoading && (
        <div className="rounded-lg border border-hairline bg-surface p-8 text-center text-[12.5px] text-ink-muted" data-testid="queue-empty">
          {query
            ? "No family matches that search."
            : filter === "undecided"
              ? "Every family in this library has been decided. 🎉 Switch the view to “Everything” to look back over them."
              : "Nothing in this view."}
        </div>
      )}
      {queueLoading && queue.length === 0 && <p className="text-[12px] text-ink-muted">Loading families…</p>}

      {batchOpen && taxonomy && (
        <BatchPanel
          items={queue}
          taxonomy={taxonomy}
          whereIs={(item) => destinationOf(taxonomy, decisionOf(item.id), item.name) ?? (decisionOf(item.id) ? "unknown category" : "not decided yet")}
          decisionOf={decisionOf}
          canUndo={undoStack.length > 0}
          canRedo={redoStack.length > 0}
          notice={batchNotice}
          onApply={commitMany}
          onUndo={undo}
          onRedo={redo}
          onClose={closeBatch}
        />
      )}

      {!batchOpen && queue.length > 0 && !current && (
        <div className="rounded-lg border border-hairline bg-surface p-8 text-center" data-testid="queue-done">
          <p className="mb-1 flex items-center justify-center gap-2 text-[14px] font-semibold text-ink">
            <FontAwesomeIcon icon={faCheck} className="text-success" /> All done for this view
          </p>
          <p className="mb-4 text-[12px] text-ink-muted">
            {counts.decided} of {counts.total} families decided
            {waitingInQueue > 0 && <> · {waitingInQueue} skipped or marked “not sure” still waiting</>}.
          </p>
          <div className="flex items-center justify-center gap-2">
            {waitingInQueue > 0 && (
              <button type="button" onClick={startOver} className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink">
                Go through the {waitingInQueue} left
              </button>
            )}
            <button type="button" onClick={onReview} className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base">
              Review &amp; apply my decisions →
            </button>
          </div>
        </div>
      )}

      {/* The studio */}
      {!batchOpen && current && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          {/* Preview */}
          <section className="min-w-0 rounded-lg border border-hairline bg-surface p-5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-[16px] font-semibold text-ink" data-testid="family-name">
                  {current.name}
                </h3>
                <p className="text-[11px] text-ink-muted">
                  <span data-testid="queue-position">
                    {index + 1} of {queue.length}
                  </span>{" "}
                  · {current.fontCount} {current.fontCount === 1 ? "style" : "styles"}
                  {detailReady && detail.engine.language && <> · {detail.engine.language}</>}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1 text-[11px]">
                <button
                  type="button"
                  onMouseDown={noFocus}
                  onClick={() => setCompareOpen((o) => !o)}
                  aria-pressed={compareOpen}
                  className={`rounded px-2 py-1 ${compareOpen ? "bg-accent text-base" : "border border-hairline text-ink-muted hover:text-ink"}`}
                >
                  Compare
                </button>
                {(["normal", "weight", "logo", "persian"] as PreviewMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onMouseDown={noFocus}
                    onClick={() => setMode(m)}
                    aria-pressed={mode === m}
                    className={`rounded px-2 py-1 ${mode === m ? "bg-accent text-base" : "border border-hairline text-ink-muted hover:text-ink"}`}
                  >
                    {m === "normal" ? "Preview" : m === "weight" ? "Weights (W)" : m === "logo" ? "Logo (L)" : "Persian (P)"}
                  </button>
                ))}
              </div>
            </div>

            <div className="min-h-[300px] rounded-md bg-base p-6" data-testid="preview" data-mode={mode}>
              {!detailReady && <p className="text-[12px] text-ink-muted">Loading preview…</p>}

              {detailReady && style && mode === "normal" && (
                <div>
                  <p className="mb-3 text-[10.5px] uppercase tracking-wide text-ink-muted" data-testid="preview-style">
                    {style.styleName ?? style.fileName} · {style.weight}
                    {style.isItalic ? " italic" : ""} · {(styleIndex % fonts.length) + 1}/{fonts.length}
                  </p>
                  <FaceText fontId={style.id} testId="preview-english" className="space-y-1 text-ink" style={{ fontStyle: undefined }}>
                    <p className="text-[34px] leading-tight">{ENGLISH_SAMPLE[0]}</p>
                    <p className="text-[20px]">{ENGLISH_SAMPLE[1]}</p>
                    <p className="text-[20px]">{ENGLISH_SAMPLE[2]}</p>
                    <p className="text-[20px]">{ENGLISH_SAMPLE[3]}</p>
                    <p className="pt-2 text-[14px] leading-relaxed text-ink-muted">{ENGLISH_PARAGRAPH}</p>
                  </FaceText>
                  <FaceText fontId={style.id} testId="preview-persian" dir="rtl" className="mt-6 space-y-1 text-ink">
                    <p className="text-[24px]">{PERSIAN_SAMPLE[0]}</p>
                    <p className="text-[16px]">{PERSIAN_SAMPLE[1]}</p>
                  </FaceText>
                </div>
              )}

              {detailReady && heaviest && lightest && regular && mode === "weight" && (
                <div className="space-y-5">
                  <FaceText fontId={heaviest.id} testId="weight-headline" className="text-[40px] leading-tight text-ink">
                    {HEADLINE_SAMPLE}
                  </FaceText>
                  <FaceText fontId={regular.id} testId="weight-body" className="text-[15px] leading-relaxed text-ink">
                    {ENGLISH_PARAGRAPH}
                  </FaceText>
                  <FaceText fontId={lightest.id} testId="weight-micro" className="text-[12px] text-ink-muted">
                    {MICROCOPY_SAMPLE}
                  </FaceText>
                  <FaceText fontId={regular.id} testId="weight-persian" dir="rtl" className="text-[18px] leading-relaxed text-ink">
                    {PERSIAN_PARAGRAPH}
                  </FaceText>
                  <p className="text-[10.5px] text-ink-muted">
                    Headline: {heaviest.weight} · body: {regular.weight} · small text: {lightest.weight}
                  </p>
                </div>
              )}

              {detailReady && style && mode === "logo" && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
                    <input
                      aria-label="Logo text"
                      value={logoText}
                      onChange={(e) => setLogoText(e.target.value)}
                      className="rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
                    />
                    <input
                      aria-label="Logo text (Persian)"
                      dir="rtl"
                      value={logoPersian}
                      onChange={(e) => setLogoPersian(e.target.value)}
                      className="rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
                    />
                    <span data-testid="preview-style">
                      {style.styleName ?? style.fileName} · {style.weight}
                      {style.isItalic ? " italic" : ""}
                    </span>
                  </div>
                  <FaceText fontId={style.id} testId="logo-latin" className="text-[64px] leading-none tracking-wide text-ink">
                    {logoText}
                  </FaceText>
                  <FaceText fontId={style.id} testId="logo-persian" dir="rtl" className="text-[56px] leading-none text-ink">
                    {logoPersian}
                  </FaceText>
                  <div className="flex items-end gap-6">
                    {[28, 16, 11].map((px) => (
                      <FaceText key={px} fontId={style.id} className="text-ink" style={{ fontSize: px }}>
                        {logoText}
                      </FaceText>
                    ))}
                  </div>
                </div>
              )}

              {detailReady && style && mode === "persian" && (
                <div>
                  <p className="mb-3 text-[10.5px] uppercase tracking-wide text-ink-muted" data-testid="preview-style">
                    {style.styleName ?? style.fileName} · {style.weight}
                    {style.isItalic ? " italic" : ""} · {(styleIndex % fonts.length) + 1}/{fonts.length}
                  </p>
                  <FaceText fontId={style.id} testId="persian-stress" dir="rtl" className="space-y-3 text-ink">
                    <p className="text-[38px] leading-snug">{PERSIAN_SAMPLE[0]}</p>
                    <p className="text-[26px] leading-snug">{PERSIAN_SAMPLE[1]}</p>
                    <p className="text-[22px] leading-snug">{PERSIAN_SAMPLE[2]}</p>
                    <p className="text-[22px]">{PERSIAN_SAMPLE[3]}</p>
                    <p className="text-[15px] leading-loose text-ink-muted">{PERSIAN_PARAGRAPH}</p>
                  </FaceText>
                </div>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-[11px] text-ink-muted">
              <span>
                Cycling every {(speed / 1000).toFixed(1)} s <KeyBadge>[</KeyBadge> slower <KeyBadge>]</KeyBadge> faster · <KeyBadge>↑</KeyBadge>
                <KeyBadge>↓</KeyBadge> step through styles
              </span>
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  onMouseDown={noFocus}
                  onClick={undo}
                  disabled={undoStack.length === 0}
                  className="flex items-center gap-1 rounded border border-hairline px-2 py-1 hover:text-ink disabled:opacity-40"
                >
                  <FontAwesomeIcon icon={faRotateLeft} className="text-[10px]" /> Undo
                </button>
                <button
                  type="button"
                  onMouseDown={noFocus}
                  onClick={redo}
                  disabled={redoStack.length === 0}
                  className="flex items-center gap-1 rounded border border-hairline px-2 py-1 hover:text-ink disabled:opacity-40"
                >
                  <FontAwesomeIcon icon={faRotateRight} className="text-[10px]" /> Redo
                </button>
              </span>
            </div>

            {compareOpen && libraryId && taxonomy && (
              <div className="mt-3">
                <ComparePanel
                  libraryId={libraryId}
                  current={detailReady ? { id: current.id, name: current.name, fonts } : null}
                  taxonomy={taxonomy}
                />
              </div>
            )}
          </section>

          {/* Palette */}
          <aside className="space-y-3">
            <section className="rounded-lg border border-hairline bg-surface p-4" data-testid="decision-panel">
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Where does it go?</p>
              <p className="mb-2 min-h-[16px] text-[11.5px]" data-testid="destination">
                {currentDecision ? (
                  <span className="text-ink">
                    {currentDecision.status === "uncertain" ? "Marked “not sure” → " : "Filed in "}
                    <span className="font-mono text-[11px]">{destination}</span>
                  </span>
                ) : pendingDestination ? (
                  <span className="text-ink-muted">
                    Pick a tier → <span className="font-mono text-[11px]">{pendingDestination}</span>
                  </span>
                ) : (
                  <span className="text-ink-muted">Not decided yet.</span>
                )}
                {currentDecision && (
                  <button type="button" onMouseDown={noFocus} onClick={clearDecision} className="ml-2 text-[11px] text-accent hover:underline">
                    Clear
                  </button>
                )}
              </p>

              {!pendingCategory && (
                <>
                  <p className="mb-1.5 text-[11.5px]" data-testid="engine-suggestion">
                    {detailReady ? (
                      suggestedCategory ? (
                        <span className="text-ink">
                          Engine suggests <span className="font-medium">{suggestedCategory.name}</span> <KeyBadge>Enter</KeyBadge>
                        </span>
                      ) : (
                        <span className="text-ink-muted">Engine thinks “{detail.engine.categoryName}” - no matching category of yours.</span>
                      )
                    ) : (
                      <span className="text-ink-muted">Looking at the letter shapes…</span>
                    )}
                  </p>
                  <div className="space-y-1" role="group" aria-label="Categories">
                    {taxonomy?.categories.map((c) => {
                      const isSuggested = c.key === suggestedKey;
                      const isCurrent = currentDecision?.status === "decided" && currentDecision.categoryKey === c.key;
                      return (
                        <button
                          key={c.key}
                          type="button"
                          onMouseDown={noFocus}
                          onClick={() => chooseCategory(c.key)}
                          data-testid={`category-${c.key}`}
                          data-suggested={isSuggested ? "true" : "false"}
                          className={`flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-[12px] transition ${
                            isCurrent ? "border-accent bg-accent/10" : isSuggested ? "border-accent/60" : "border-hairline hover:bg-elevated"
                          }`}
                        >
                          <KeyBadge>{c.key}</KeyBadge>
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                          <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                          {isSuggested && <span className="shrink-0 text-[10px] text-accent">suggested</span>}
                          <span className="shrink-0 text-[10.5px] text-ink-muted">{perCategory[c.key] ?? 0}</span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {pendingCategory && pendingCategoryDef && (
                <div data-testid="tier-stage">
                  <p className="mb-1.5 flex items-center gap-2 text-[11.5px] text-ink">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: pendingCategoryDef.color }} />
                    {pendingCategoryDef.name} - how good is it?
                  </p>
                  <div className="space-y-1" role="group" aria-label="Tiers">
                    {taxonomy?.tiers.map((t) => (
                      <button
                        key={t.key}
                        type="button"
                        onMouseDown={noFocus}
                        onClick={() => chooseTier(t.key)}
                        data-testid={`tier-${t.key}`}
                        className="flex w-full items-center gap-2 rounded-md border border-hairline px-2 py-1.5 text-left text-[12px] hover:bg-elevated"
                      >
                        <KeyBadge>{t.key}</KeyBadge>
                        <span className="min-w-0 flex-1 truncate text-ink">{t.name}</span>
                      </button>
                    ))}
                    <button
                      type="button"
                      onMouseDown={noFocus}
                      onClick={() => chooseTier(null)}
                      className="flex w-full items-center gap-2 rounded-md border border-hairline px-2 py-1.5 text-left text-[12px] text-ink-muted hover:bg-elevated"
                    >
                      <KeyBadge>Enter</KeyBadge> Category only - no tier
                    </button>
                    <button
                      type="button"
                      onMouseDown={noFocus}
                      onClick={() => setPendingCategory(null)}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[11.5px] text-ink-muted hover:text-ink"
                    >
                      <KeyBadge>Esc</KeyBadge> Back
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onMouseDown={noFocus}
                  onClick={skip}
                  className="flex-1 rounded-md border border-hairline px-2 py-1.5 text-[11.5px] text-ink-muted hover:text-ink"
                >
                  <KeyBadge>Space</KeyBadge> Skip
                </button>
                <button
                  type="button"
                  onMouseDown={noFocus}
                  onClick={markUncertain}
                  className="flex-1 rounded-md border border-hairline px-2 py-1.5 text-[11.5px] text-ink-muted hover:text-ink"
                >
                  <KeyBadge>/</KeyBadge> Not sure
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-hairline bg-surface p-4 text-[11px] text-ink-muted" data-testid="legend">
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide">Shortcuts</p>
              <ul className="space-y-1">
                <li>
                  <KeyBadge>1</KeyBadge>-<KeyBadge>0</KeyBadge> category, then <KeyBadge>1</KeyBadge>-<KeyBadge>5</KeyBadge> tier
                </li>
                <li>
                  <KeyBadge>Enter</KeyBadge> engine’s suggestion · again = no tier
                </li>
                <li>
                  <KeyBadge>Esc</KeyBadge> back · <KeyBadge>Space</KeyBadge> skip · <KeyBadge>/</KeyBadge> not sure
                </li>
                <li>
                  <KeyBadge>←</KeyBadge> <KeyBadge>→</KeyBadge> previous / next
                </li>
                <li>
                  <KeyBadge>Ctrl+Z</KeyBadge> undo · <KeyBadge>Ctrl+Y</KeyBadge> redo
                </li>
                <li>
                  <KeyBadge>W</KeyBadge> weights · <KeyBadge>L</KeyBadge> logo · <KeyBadge>P</KeyBadge> Persian
                </li>
              </ul>
            </section>
          </aside>
        </div>
      )}

      {editorOpen && taxonomy && (
        <TaxonomyEditor
          taxonomy={taxonomy}
          onClose={() => setEditorOpen(false)}
          onSaved={(t) => {
            setTaxonomy(t);
            detailCache.current.clear();
            setEditorOpen(false);
            setDetail(null);
            void refreshSummary();
            // Re-read the family on screen: its suggested category is expressed in the NEW taxonomy.
            if (currentId) {
              callCore<FamilyDetail>("curation.family", { familyId: currentId })
                .then((d) => {
                  detailCache.current.set(currentId, d);
                  setDetail(d);
                })
                .catch((err) => setError(describeError(err)));
            }
          }}
        />
      )}
    </div>
  );
}
