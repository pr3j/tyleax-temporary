import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faClockRotateLeft, faRotateLeft, faCheck } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { baseName } from "../../core/baseName";
import { describeError } from "../../core/describeError";
import { useOnActivate } from "../../core/useOnActivate";
import { EmptyState } from "../ui/EmptyState";

interface HistoryEntry {
  id: string;
  operation: "MOVE" | "COPY";
  sourcePath: string;
  targetPath: string;
  context: string;
  timestamp: number;
  status: string;
}

/** Stage 7's per-file-operation undo - unchanged by the Stage 10 split;
 * only its home moved, from being the whole of RecoveryCenter.tsx to
 * being one of its two tabs alongside DisasterRecoveryPanel. */
export function TimeMachinePanel({ active = true }: { active?: boolean }) {
  // null = not loaded yet. (An empty list means "nothing has moved"; a failed load must not look like that.)
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ history: HistoryEntry[] }>("timemachine.listHistory");
      setHistory(result.history);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Moves made by the Organizer while you were elsewhere must be listed when you come back.
  useOnActivate(active, () => void refresh());

  async function handleUndo(entry: HistoryEntry) {
    setUndoing(entry.id);
    setError(null);
    setMessage(null);
    try {
      await callCore("timemachine.undo", { id: entry.id });
      setMessage(`Restored ${baseName(entry.targetPath)} to its original location.`);
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setUndoing(null);
    }
  }

  const loadProblem = loadError && (
    <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      <span>{history === null ? `The history could not be loaded: ${loadError}` : `The list could not be refreshed: ${loadError}`}</span>
      <button onClick={() => void refresh()} className="shrink-0 rounded border border-danger/40 px-2 py-1 text-[11px] hover:bg-danger/10">
        Try again
      </button>
    </div>
  );

  if (history === null) return loadProblem ? <div className="mx-auto max-w-3xl px-8 py-8">{loadProblem}</div> : null;

  if (history.length === 0) {
    return (
      <EmptyState
        icon={faClockRotateLeft}
        title="Time Machine"
        description="Every file the Organizer or Repair tools move is logged here first. Nothing has moved anything yet."
      />
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-8 py-8">
      {loadProblem}
      {message && (
        <div role="status" className="mb-4 flex items-center gap-2 rounded-md border border-success/30 bg-success/10 p-3 text-[12px] text-success">
          <FontAwesomeIcon icon={faCheck} />
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      <ul className="space-y-2">
        {history.map((entry) => {
          const failed = entry.status === "FAILED";
          return (
            <li
              key={entry.id}
              className={`flex items-center justify-between gap-3 rounded-lg border p-4 ${
                failed ? "border-danger/30 bg-danger/5" : "border-hairline bg-surface"
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                  {entry.operation} · {new Date(entry.timestamp * 1000).toLocaleString()}
                  {failed && <span className="ml-2 normal-case tracking-normal text-danger">Lost during a crash</span>}
                </p>
                <p className="truncate font-mono text-[11px] text-ink-muted">
                  {baseName(entry.sourcePath)}
                </p>
                <p className="truncate font-mono text-[11px] text-ink">→ {entry.targetPath}</p>
                {failed && (
                  <p className="mt-1 text-[11px] text-danger">
                    Tyleax crashed mid-operation and couldn't find this file at either its
                    original or new location afterward - it may need to be re-imported.
                  </p>
                )}
              </div>
              {entry.operation === "MOVE" && entry.status === "COMMITTED" && (
                <button
                  onClick={() => handleUndo(entry)}
                  disabled={undoing === entry.id}
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted transition hover:text-ink disabled:opacity-50"
                >
                  <FontAwesomeIcon icon={faRotateLeft} className="text-[10px]" />
                  {undoing === entry.id ? "Undoing…" : "Undo"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
