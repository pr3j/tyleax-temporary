import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faBookmark, faRotate, faSliders, faXmark } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../../core/client";
import { describeError } from "../../core/describeError";
import { useJobs } from "../../core/useJobs";

export interface AxisCategory {
  name: string;
  label: string;
  min: number;
  max: number | null;
}

export interface AxisBucket {
  min: number;
  max: number | null;
  count: number;
}

export interface AxisDistribution {
  label: string;
  total: number;
  measured: number;
  buckets: AxisBucket[];
  categories: AxisCategory[];
}

export type AxisRanges = Partial<Record<string, { min?: number; max?: number }>>;

export interface SearchState {
  ranges: AxisRanges;
  scripts: string[];
  isItalic: boolean | null;
  isVariable: boolean | null;
}

const EMPTY_STATE: SearchState = { ranges: {}, scripts: [], isItalic: null, isVariable: null };

function ChartPanel({
  dist,
  selection,
  onSelection,
  formatValue,
}: {
  dist: AxisDistribution;
  selection: { min?: number; max?: number } | undefined;
  onSelection: (selection: { min?: number; max?: number } | undefined) => void;
  formatValue: (v: number) => string;
}) {
  // A ref, not state: the next pointer move must see the drag start even if React has not re-rendered yet.
  const dragging = useRef<{ startFrac: number } | null>(null);

  const maxCount = Math.max(1, ...dist.buckets.map((b) => b.count));
  const coverage = dist.total > 0 ? Math.round((dist.measured / dist.total) * 100) : 0;
  const selectionActive = selection != null && (selection.min != null || selection.max != null);

  function selectionStyle(): React.CSSProperties | undefined {
    if (!selectionActive) return undefined;
    const first = dist.buckets[0];
    const last = dist.buckets[dist.buckets.length - 1];
    const span = (last.max ?? last.min) - first.min;
    const left = selection!.min != null ? (selection!.min - first.min) / span : 0;
    const right = selection!.max != null ? Math.min(1, (selection!.max - first.min) / span) : 1;
    return { left: `${Math.max(0, left) * 100}%`, width: `${Math.max(0, right - left) * 100}%` };
  }

  function valueAtFrac(frac: number): number {
    const first = dist.buckets[0];
    const last = dist.buckets[dist.buckets.length - 1];
    const span = (last.max ?? last.min) - first.min;
    return first.min + Math.min(1, Math.max(0, frac)) * span;
  }

  function handlePointerDown(e: React.PointerEvent) {
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    dragging.current = { startFrac: frac };
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (!dragging.current) return;
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const lo = Math.min(dragging.current.startFrac, frac);
    const hi = Math.max(dragging.current.startFrac, frac);
    const min = valueAtFrac(lo);
    const max = valueAtFrac(hi);
    onSelection(Math.abs(max - min) < 0.00001 ? { min, max: undefined } : { min, max });
  }

  const firstLabel = formatValue(dist.buckets[0].min);
  const lastBucket = dist.buckets[dist.buckets.length - 1];
  const lastLabel = formatValue(lastBucket.max ?? lastBucket.min);

  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-hairline bg-elevated/50 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">{dist.label}</p>
        <div className="flex items-center gap-1">
          {coverage < 100 && (
            <span
              className="rounded bg-warning/10 px-1.5 py-0.5 text-[9px] text-warning"
              title={`${dist.measured} of ${dist.total} fonts measured`}
            >
              {coverage}% measured
            </span>
          )}
          <button
            onClick={() => onSelection(undefined)}
            disabled={!selectionActive}
            title="Reset this chart"
            className="flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:text-ink disabled:opacity-30"
          >
            <FontAwesomeIcon icon={faXmark} className="text-[8px]" />
          </button>
        </div>
      </div>

      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => { dragging.current = null; }}
        onPointerCancel={() => { dragging.current = null; }}
        className={`relative h-12 cursor-crosshair select-none overflow-hidden rounded border ${
          selectionActive ? "border-accent/60" : "border-hairline"
        }`}
      >
        <div className="flex h-full items-end">
          {dist.buckets.map((bucket, i) => {
            const height = (bucket.count / maxCount) * 100;
            return (
              <div
                key={i}
                className="relative flex-1"
                title={`${formatValue(bucket.min)}-${bucket.max != null ? formatValue(bucket.max) : "∞"} · ${bucket.count}`}
              >
                <div className="w-full rounded-t-sm bg-accent/25" style={{ height: `${Math.max(2, height)}%` }} />
              </div>
            );
          })}
        </div>
        {selectionActive && (
          <div className="pointer-events-none absolute inset-y-0 bg-accent/30" style={selectionStyle()} />
        )}
      </div>

      <div className="flex justify-between font-mono text-[9px] text-ink-muted">
        <span>{firstLabel}</span>
        <span>{lastLabel}</span>
      </div>

      <div className="flex flex-wrap gap-1">
        {dist.categories.map((category) => {
          const active =
            selection != null &&
            selection.min === category.min &&
            (category.max == null ? selection.max == null : selection.max === category.max);
          return (
            <button
              key={category.name}
              onClick={() => {
                if (active) {
                  onSelection(undefined);
                } else {
                  const next: { min?: number; max?: number } = { min: category.min };
                  if (category.max != null) next.max = category.max;
                  onSelection(next);
                }
              }}
              className={`rounded-full border px-2 py-0.5 text-[9.5px] transition-colors ${
                active ? "border-accent bg-accent/10 text-accent" : "border-hairline text-ink-muted hover:text-ink"
              }`}
            >
              {category.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ChartSearchProps {
  libraryId?: string;
  state: SearchState;
  onChange: (patch: Partial<SearchState>) => void;
  buildQuery: () => Record<string, unknown>;
  applyQuery: (query: Record<string, unknown>) => void;
  onSearch: () => void;
}

const SCRIPT_OPTIONS = ["latin", "cyrillic", "greek", "arabic", "persian", "hebrew", "devanagari", "cjk"];

function ToggleGroup({
  label,
  value,
  onChange,
  trueLabel,
  falseLabel,
}: {
  label: string;
  value: boolean | null;
  onChange: (v: boolean | null) => void;
  trueLabel: string;
  falseLabel: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <p className="text-[10px] font-medium text-ink-muted">{label}</p>
      <div className="flex gap-0.5 rounded-md border border-hairline bg-base p-0.5">
        {[
          { v: null, label: "Any" },
          { v: true, label: trueLabel },
          { v: false, label: falseLabel },
        ].map((opt) => (
          <button
            key={String(opt.v)}
            type="button"
            onClick={() => onChange(opt.v)}
            className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
              value === opt.v ? "bg-accent/10 text-accent" : "text-ink-muted hover:text-ink"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface SavedSearch {
  id: string;
  name: string;
  query: Record<string, unknown>;
}

export function ChartSearch({ libraryId, state, onChange, buildQuery, applyQuery, onSearch }: ChartSearchProps) {
  const { startJob } = useJobs();
  const [axes, setAxes] = useState<Record<string, AxisDistribution> | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [measureError, setMeasureError] = useState<string | null>(null);
  const [measureResult, setMeasureResult] = useState<{ analyzed: number; failed: unknown[]; skipped: number } | null>(null);
  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [saveName, setSaveName] = useState("");
  const [showSaveForm, setShowSaveForm] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const distRequest = useRef(0);

  const refreshDistributions = useCallback(async () => {
    const mine = ++distRequest.current;
    try {
      const result = await callCore<{ axes: Record<string, AxisDistribution> }>("search.distributions", {
        libraryId,
      });
      if (mine !== distRequest.current) return; // another library was chosen meanwhile
      setAxes(result.axes);
      setProblem(null);
    } catch (err) {
      if (mine === distRequest.current) setProblem(`The charts could not be loaded: ${describeError(err)}`);
    }
  }, [libraryId]);

  useEffect(() => {
    refreshDistributions();
  }, [refreshDistributions]);

  useEffect(() => {
    let alive = true;
    callCore<{ savedSearches: SavedSearch[] }>("search.listSaved")
      .then((r) => {
        if (alive) setSaved(r.savedSearches);
      })
      .catch((err) => {
        if (alive) setProblem(`Saved searches could not be loaded: ${describeError(err)}`);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const unlisten = onCoreEvent<{ jobType: string; result?: { analyzed: number; failed: unknown[]; skipped: number } }>(
      "job.completed",
      (payload) => {
        if (payload?.jobType === "library.computeMeasurements") {
          setAnalyzing(false);
          setMeasureError(null);
          if (payload.result) setMeasureResult(payload.result);
          refreshDistributions();
        }
      },
    );
    return () => {
      unlisten.then((f) => f());
    };
  }, [refreshDistributions]);

  useEffect(() => {
    const unlisten = onCoreEvent<{ jobType: string; message?: string }>("job.failed", (payload) => {
      if (payload?.jobType === "library.computeMeasurements") {
        setAnalyzing(false);
        setMeasureError(payload.message ?? "The measurement job failed. Check Job Monitor for details.");
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const totalFonts = axes ? Math.max(...Object.values(axes).map((a) => a.total), 0) : 0;
  const measuredFonts = axes ? Math.min(...Object.values(axes).map((a) => a.measured)) : 0;
  const needsAnalysis = axes != null && measuredFonts < totalFonts;

  const rangeActive =
    state.ranges != null &&
    Object.keys(state.ranges).some(
      (axis) => state.ranges[axis] && (state.ranges[axis]!.min != null || state.ranges[axis]!.max != null),
    );
  // "Reset all" clears the ranges AND the style / axes / script filters, so it must show for any of them.
  const anyFilterActive = rangeActive || state.scripts.length > 0 || state.isItalic != null || state.isVariable != null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!saveName.trim()) return;
    try {
      await callCore("search.save", { name: saveName.trim(), query: buildQuery() });
      setSaveName("");
      setShowSaveForm(false);
      const r = await callCore<{ savedSearches: SavedSearch[] }>("search.listSaved");
      setSaved(r.savedSearches);
      setProblem(null);
    } catch (err) {
      setProblem(`The search could not be saved: ${describeError(err)}`);
    }
  }

  async function handleDeleteSaved(id: string) {
    try {
      await callCore("search.deleteSaved", { id });
      const r = await callCore<{ savedSearches: SavedSearch[] }>("search.listSaved");
      setSaved(r.savedSearches);
      setProblem(null);
    } catch (err) {
      setProblem(`The saved search could not be deleted: ${describeError(err)}`);
    }
  }

  async function handleMeasure() {
    setAnalyzing(true);
    setMeasureError(null);
    try {
      await startJob("library.computeMeasurements", { libraryId });
    } catch (err) {
      setAnalyzing(false); // it never started, so there is nothing to wait for
      setMeasureError(describeError(err));
    }
  }

  function applySaved(query: Record<string, unknown>) {
    applyQuery(query);
    onSearch();
  }

  function formatValue(axis: string, value: number): string {
    if (axis === "xHeightRatio") return value.toFixed(2);
    return String(Math.round(value * 100) / 100);
  }

  return (
    <div className="border-b border-hairline bg-elevated/30 px-4 py-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
          <FontAwesomeIcon icon={faSliders} className="text-[10px] text-ink-muted" />
          Advanced search
          <span className="font-normal text-ink-muted">- drag across a chart to filter that axis, or pick a category.</span>
        </p>
        <div className="flex items-center gap-1.5">
          {saved.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {saved.map((s) => (
                <span key={s.id} className="flex items-center gap-1 rounded-full border border-hairline py-0.5 pl-2 pr-1 text-[10px] text-ink">
                  <button onClick={() => applySaved(s.query)} className="hover:text-accent">
                    {s.name}
                  </button>
                  <button
                    onClick={() => void handleDeleteSaved(s.id)}
                    className="flex h-3.5 w-3.5 items-center justify-center rounded-full text-ink-muted hover:text-danger"
                    title="Delete saved search"
                  >
                    <FontAwesomeIcon icon={faXmark} className="text-[8px]" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <button
            onClick={() => setShowSaveForm((v) => !v)}
            className="flex items-center gap-1 rounded border border-hairline px-2 py-0.5 text-[10px] text-ink-muted hover:text-ink"
          >
            <FontAwesomeIcon icon={faBookmark} className="text-[8px]" />
            Save search
          </button>
          {anyFilterActive && (
            <button
              onClick={() => onChange(EMPTY_STATE)}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-ink-muted hover:text-danger"
            >
              Reset all
            </button>
          )}
        </div>
      </div>

      {problem && (
        <p role="alert" className="mb-2 rounded-md border border-danger/30 bg-danger/5 px-2.5 py-1.5 text-[11px] text-danger">
          {problem}
        </p>
      )}

      {showSaveForm && (
        <form onSubmit={handleSave} className="mb-2 flex gap-1.5">
          <input
            required
            autoFocus
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder="Name this search…"
            className="w-56 rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
          />
          <button type="submit" className="rounded bg-accent px-2.5 py-1 text-[11px] font-medium text-base">
            Save
          </button>
        </form>
      )}

      <div className="mb-2.5 flex items-center gap-6">
        <ToggleGroup
          label="Style"
          value={state.isItalic}
          onChange={(v) => onChange({ isItalic: v })}
          trueLabel="Italic"
          falseLabel="Upright"
        />
        <ToggleGroup
          label="Axes"
          value={state.isVariable}
          onChange={(v) => onChange({ isVariable: v })}
          trueLabel="Variable"
          falseLabel="Static"
        />
      </div>

      <div className="flex items-start gap-2.5">
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2.5 lg:grid-cols-4">
          {axes &&
            Object.entries(axes).map(([axis, dist]) => (
              <ChartPanel
                key={axis}
                dist={dist}
                selection={state.ranges[axis]}
                onSelection={(selection) => {
                  const next = { ...state.ranges };
                  if (selection) next[axis] = selection;
                  else delete next[axis];
                  onChange({ ranges: next });
                }}
                formatValue={(v) => formatValue(axis, v)}
              />
            ))}
        </div>

        <div className="flex w-44 shrink-0 flex-col gap-2.5">
          {needsAnalysis && (
            <div className="rounded-md border border-warning/30 bg-warning/5 p-2">
              <p className="mb-1.5 text-[10px] text-ink-muted">
                {totalFonts - measuredFonts} fonts aren't measured yet - charts reflect only measured ones.
              </p>
              <button
                onClick={() => void handleMeasure()}
                disabled={analyzing}
                className="flex w-full items-center justify-center gap-1.5 rounded border border-warning/40 px-2 py-1 text-[10px] text-warning hover:bg-warning/10 disabled:opacity-50"
              >
                <FontAwesomeIcon icon={faRotate} className={`text-[9px] ${analyzing ? "animate-spin" : ""}`} />
                {analyzing ? "Measuring…" : "Measure all fonts"}
              </button>
            </div>
          )}

          {measureError && (
            <div className="flex items-start gap-1.5 rounded-md border border-danger/30 bg-danger/5 p-2 text-[10px] text-danger">
              <FontAwesomeIcon icon={faXmark} className="mt-0.5" />
              <span>
                Measuring failed - <span className="break-all">{measureError}</span>
              </span>
            </div>
          )}

          {measureResult && !measureError && (
            <div className="rounded-md border border-success/30 bg-success/5 p-2 text-[10px] text-ink">
              {measureResult.analyzed} font{measureResult.analyzed === 1 ? "" : "s"} measured
              {measureResult.skipped > 0 ? `, ${measureResult.skipped} already done` : ""}
              {measureResult.failed.length > 0
                ? `, ${measureResult.failed.length} could not be measured (see Job Monitor)`
                : ""}
              .
            </div>
          )}

          <div>
            <p className="mb-1 text-[10px] font-medium text-ink-muted">Language / script support</p>
            <div className="flex flex-wrap gap-1">
              {SCRIPT_OPTIONS.map((script) => (
                <button
                  key={script}
                  onClick={() =>
                    onChange({
                      scripts: state.scripts.includes(script)
                        ? state.scripts.filter((s) => s !== script)
                        : [...state.scripts, script],
                    })
                  }
                  className={`rounded-full border px-2 py-0.5 text-[9.5px] capitalize transition-colors ${
                    state.scripts.includes(script)
                      ? "border-accent bg-elevated text-ink"
                      : "border-hairline text-ink-muted hover:text-ink"
                  }`}
                >
                  {script}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
