import { useCallback, useEffect, useRef, useState } from "react";
import { callCore, onCoreEvent } from "./client";

export interface Job {
  id: string;
  jobType: string;
  status: "queued" | "running" | "complete" | "failed" | "cancelled";
  progress: number;
  total: number | null;
  message: string | null;
  createdAt: string;
  updatedAt: string;
  /** Stage 8 additions - see core/jobs/manager.py's module docstring. */
  priority: number;
  dependsOn: string[];
  scheduledFor: string | null;
  result: unknown;
  isPaused: boolean;
  workflowRunId: string | null;
}

/**
 * Background job engine, frontend half. Jobs are rare and short-lived in
 * Stage 2 (there's only `library.verify` so far), so a light poll plus
 * event-triggered refreshes is simpler and just as correct as a fully
 * event-driven store - worth revisiting once real long jobs (font
 * scanning, Stage 4) make polling wasteful.
 *
 * Stage 8 added `job.cancelled` to the events this refreshes on (Stage
 * 2 never needed it - nothing could be cancelled yet) and the four
 * lifecycle controls Job Monitor's Pause/Resume/Cancel/Retry buttons
 * call directly.
 */
/** How often a stream of `job.progress` events may refresh the list. */
const PROGRESS_REFRESH_MS = 250;

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ jobs: Job[] }>("jobs.list", { limit: 20 });
      setJobs(result.jobs);
    } catch {
      /* core not reachable right now; keep showing the last known state */
    }
  }, []);

  // A job can report progress once per item (once per font while measuring). Every one of those used to cost a full
  // `jobs.list` request - from each of the hook's users. Progress now refreshes at most once per interval.
  const progressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshSoon = useCallback(() => {
    if (progressTimer.current) return; // one is already on its way; it will read the latest state
    progressTimer.current = setTimeout(() => {
      progressTimer.current = null;
      void refresh();
    }, PROGRESS_REFRESH_MS);
  }, [refresh]);

  useEffect(() => {
    refresh();
    const unlistenQueued = onCoreEvent("job.queued", () => refresh());
    const unlistenStarted = onCoreEvent("job.started", () => refresh());
    const unlistenProgress = onCoreEvent("job.progress", () => refreshSoon());
    const unlistenCompleted = onCoreEvent("job.completed", () => refresh());
    const unlistenFailed = onCoreEvent("job.failed", () => refresh());
    const unlistenCancelled = onCoreEvent("job.cancelled", () => refresh());

    return () => {
      if (progressTimer.current) clearTimeout(progressTimer.current);
      progressTimer.current = null;
      unlistenQueued.then((f) => f());
      unlistenStarted.then((f) => f());
      unlistenProgress.then((f) => f());
      unlistenCompleted.then((f) => f());
      unlistenFailed.then((f) => f());
      unlistenCancelled.then((f) => f());
    };
  }, [refresh, refreshSoon]);

  const startJob = useCallback(
    async (jobType: string, params?: Record<string, unknown>, priority?: number) => {
      await callCore("jobs.start", { jobType, params, priority });
    },
    [],
  );

  const pauseJob = useCallback(async (id: string) => {
    await callCore("jobs.pause", { id });
  }, []);

  const resumeJob = useCallback(async (id: string) => {
    await callCore("jobs.resume", { id });
  }, []);

  const cancelJob = useCallback(async (id: string) => {
    await callCore("jobs.cancel", { id });
  }, []);

  const retryJob = useCallback(async (id: string) => {
    await callCore("jobs.retry", { id });
  }, []);

  const active = jobs.filter((j) => j.status === "queued" || j.status === "running");

  return { jobs, active, startJob, pauseJob, resumeJob, cancelJob, retryJob, refresh };
}
