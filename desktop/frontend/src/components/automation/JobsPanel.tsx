import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faBan,
  faGaugeHigh,
  faPause,
  faPlay,
  faRotateRight,
} from "@fortawesome/free-solid-svg-icons";
import { describeError } from "../../core/describeError";
import { useJobs, type Job } from "../../core/useJobs";
import { EmptyState } from "../ui/EmptyState";

const STATUS_COLOR: Record<Job["status"], string> = {
  complete: "text-success",
  failed: "text-danger",
  cancelled: "text-ink-muted",
  running: "text-info",
  queued: "text-ink-muted",
};

/** A simple, real linear extrapolation from elapsed time and current
 * progress - not a historical-average model. Deliberately the
 * simplest thing that's still an honest estimate rather than a
 * decorative number: elapsed / progress * remaining. */
function estimateRemaining(job: Job): string | null {
  if (job.status !== "running" || !job.total || job.progress <= 0) return null;
  const elapsedMs = Date.now() - new Date(job.createdAt).getTime();
  const remaining = (elapsedMs / job.progress) * (job.total - job.progress);
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  const seconds = Math.round(remaining / 1000);
  if (seconds < 60) return `~${seconds}s remaining`;
  return `~${Math.round(seconds / 60)}m remaining`;
}

export function JobsPanel() {
  const { jobs, pauseJob, resumeJob, cancelJob, retryJob } = useJobs();
  const [error, setError] = useState<string | null>(null);

  /** Runs a job button's action; a refusal is explained instead of the button silently doing nothing. */
  async function act(action: (id: string) => Promise<void>, id: string) {
    setError(null);
    try {
      await action(id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  if (jobs.length === 0) {
    return (
      <EmptyState
        icon={faGaugeHigh}
        title="No jobs yet"
        description="Long-running work - scanning a library, computing measurements, workflow runs - shows up here while it's in progress and stays for a while after, so you can see what happened."
      />
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-ink">Job Monitor</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Everything running in the background - including workflow runs, which execute as jobs too.
        </p>
      </header>

      {error && (
        <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </p>
      )}

      <ul className="space-y-2.5">
        {jobs.map((job) => {
          const eta = estimateRemaining(job);
          const pct = job.total ? Math.min(100, Math.round((job.progress / job.total) * 100)) : job.progress;
          return (
            <li key={job.id} className="rounded-lg border border-hairline bg-surface p-4">
              <div className="mb-1.5 flex items-center justify-between">
                <div>
                  <p className="text-[13px] font-medium text-ink">
                    {job.jobType}
                    {job.priority > 0 && (
                      <span className="ml-1.5 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">
                        priority {job.priority}
                      </span>
                    )}
                    {job.isPaused && (
                      <span className="ml-1.5 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-ink-muted">
                        paused
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-ink-muted">
                    {job.message ?? job.status}
                    {eta && ` · ${eta}`}
                  </p>
                </div>
                <span className={`text-[11px] font-medium ${STATUS_COLOR[job.status]}`}>{job.status}</span>
              </div>

              {(job.status === "running" || job.status === "queued") && (
                <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full rounded-full bg-accent transition-[width]"
                    style={{ width: `${job.status === "running" ? pct : 0}%` }}
                  />
                </div>
              )}

              <div className="flex justify-end gap-1.5">
                {job.status === "queued" && !job.isPaused && (
                  <button
                    onClick={() => void act(pauseJob, job.id)}
                    className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <FontAwesomeIcon icon={faPause} className="text-[9px]" /> Pause
                  </button>
                )}
                {job.status === "queued" && job.isPaused && (
                  <button
                    onClick={() => void act(resumeJob, job.id)}
                    className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <FontAwesomeIcon icon={faPlay} className="text-[9px]" /> Resume
                  </button>
                )}
                {(job.status === "queued" || job.status === "running") && (
                  <button
                    onClick={() => void act(cancelJob, job.id)}
                    className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-danger"
                  >
                    <FontAwesomeIcon icon={faBan} className="text-[9px]" /> Cancel
                  </button>
                )}
                {(job.status === "failed" || job.status === "cancelled") && (
                  <button
                    onClick={() => void act(retryJob, job.id)}
                    className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <FontAwesomeIcon icon={faRotateRight} className="text-[9px]" /> Retry
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
