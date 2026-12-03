import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faChartLine,
  faFolderTree,
  faMagnifyingGlass,
  faMicrochip,
  faCamera,
} from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../core/client";
import { describeError } from "../core/describeError";
import { useOnActivate } from "../core/useOnActivate";
import { EmptyState } from "../components/ui/EmptyState";

interface Summary {
  avgScanMs: number | null;
  avgSearchMs: number | null;
  currentMemoryMb: number | null;
}

interface Metric {
  id: string;
  category: "scan" | "search" | "memory";
  label: string | null;
  durationMs: number | null;
  memoryMb: number | null;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

const CATEGORY_ICON: Record<Metric["category"], typeof faFolderTree> = {
  scan: faFolderTree,
  search: faMagnifyingGlass,
  memory: faMicrochip,
};

function formatMs(ms: number | null): string {
  if (ms === null) return "-";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatMeta(meta: Record<string, unknown> | null): string | null {
  if (!meta) return null;
  return Object.entries(meta)
    .map(([key, value]) => `${key}: ${value}`)
    .join(" · ");
}

/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function PerformanceProfiler({ active = true }: { active?: boolean }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [history, setHistory] = useState<Metric[] | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [summaryResult, historyResult] = await Promise.all([
        callCore<Summary>("performance.getSummary"),
        callCore<{ history: Metric[] }>("performance.getHistory", { limit: 50 }),
      ]);
      setSummary(summaryResult);
      setHistory(historyResult.history);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The point of this screen is the scans and searches you ran since you last looked.
  useOnActivate(active, () => void refresh());

  async function captureSnapshot() {
    setCapturing(true);
    setError(null);
    try {
      await callCore("performance.captureSnapshot", { label: "Manual snapshot" });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCapturing(false);
    }
  }

  const loadProblem = loadError && (
    <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      <span>{summary === null ? `The metrics could not be loaded: ${loadError}` : `The figures could not be refreshed: ${loadError}`}</span>
      <button onClick={() => void refresh()} className="shrink-0 rounded border border-danger/40 px-2 py-1 text-[11px] hover:bg-danger/10">
        Try again
      </button>
    </div>
  );

  // Not loaded yet: nothing - but a FAILED load must say so (it used to leave a blank page with no way to retry).
  if (summary === null || history === null) return loadProblem ? <div className="mx-auto max-w-3xl px-8 py-8">{loadProblem}</div> : null;

  return (
    <div className="mx-auto max-w-3xl px-8 py-8">
      <header className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Performance Profiler</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            Real timing from every scan and search, and memory readings over time - not estimates.
          </p>
        </div>
        <button
          onClick={captureSnapshot}
          disabled={capturing}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted transition hover:text-ink disabled:opacity-50"
        >
          <FontAwesomeIcon icon={faCamera} className="text-[10px]" />
          {capturing ? "Capturing…" : "Capture Snapshot"}
        </button>
      </header>

      {loadProblem}

      {error && (
        <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      <div className="mb-8 grid grid-cols-3 gap-3">
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="flex items-center gap-1.5 text-[11px] text-ink-muted">
            <FontAwesomeIcon icon={faFolderTree} className="text-[10px]" /> Avg. scan time
          </p>
          <p className="mt-1.5 text-xl font-semibold text-ink">{formatMs(summary.avgScanMs)}</p>
        </div>
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="flex items-center gap-1.5 text-[11px] text-ink-muted">
            <FontAwesomeIcon icon={faMagnifyingGlass} className="text-[10px]" /> Avg. search time
          </p>
          <p className="mt-1.5 text-xl font-semibold text-ink">{formatMs(summary.avgSearchMs)}</p>
        </div>
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="flex items-center gap-1.5 text-[11px] text-ink-muted">
            <FontAwesomeIcon icon={faMicrochip} className="text-[10px]" /> Memory right now
          </p>
          <p className="mt-1.5 text-xl font-semibold text-ink">
            {summary.currentMemoryMb === null ? "-" : `${summary.currentMemoryMb.toFixed(1)} MB`}
          </p>
        </div>
      </div>

      <h2 className="mb-3 text-[13px] font-medium text-ink">Recent activity</h2>

      {history.length === 0 ? (
        <EmptyState
          icon={faChartLine}
          title="No metrics yet"
          description="Run a library scan or a search, or capture a memory snapshot above, and it'll show up here."
        />
      ) : (
        <ul className="space-y-1.5">
          {history.map((metric) => (
            <li
              key={metric.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface px-4 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <FontAwesomeIcon icon={CATEGORY_ICON[metric.category]} className="shrink-0 text-[11px] text-ink-muted" />
                <div className="min-w-0">
                  <p className="truncate text-[12px] text-ink">{metric.label ?? metric.category}</p>
                  {formatMeta(metric.meta) && (
                    <p className="truncate text-[11px] text-ink-muted">{formatMeta(metric.meta)}</p>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[12px] font-medium text-ink">{formatMs(metric.durationMs)}</p>
                <p className="text-[10px] text-ink-muted">{new Date(metric.createdAt).toLocaleTimeString()}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
