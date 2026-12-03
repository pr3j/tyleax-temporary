import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faDatabase,
  faShieldHalved,
  faCircleCheck,
  faTriangleExclamation,
  faTrash,
  faRotateLeft,
  faBan,
  faSpinner,
  faChevronDown,
  faChevronRight,
  faFont,
  faTableColumns,
  faLayerGroup,
  faStamp,
  faImages,
  faPalette,
  faBookOpen,
  faDna,
  faLink,
  faFolderTree,
  faGears,
} from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { baseName } from "../../core/baseName";
import { describeError } from "../../core/describeError";
import { useOnActivate } from "../../core/useOnActivate";
import { EmptyState } from "../ui/EmptyState";

interface Backup {
  id: string;
  filePath: string;
  sizeBytes: number;
  appVersion: string;
  dbSchemaVersion: string;
  source: "manual" | "automation" | "safety";
  notes: string | null;
  createdAt: string;
  fileExists: boolean;
}

interface BackupSummary {
  [table: string]: { label: string; count: number } | number;
}

const TABLE_ICONS: Record<string, typeof faDatabase> = {
  fonts: faFont,
  comparisons: faTableColumns,
  collections: faLayerGroup,
  templates: faStamp,
  moodboard_boards: faImages,
  brand_systems: faPalette,
  journal_entries: faBookOpen,
  font_dna: faDna,
  font_relationships: faLink,
  projects: faFolderTree,
  workflows: faGears,
};

interface StagedRestore {
  backupId: string;
  backupPath: string;
  stagedAt: string;
}

const SOURCE_LABEL: Record<Backup["source"], string> = {
  manual: "Manual",
  automation: "Automation",
  safety: "Safety copy",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DisasterRecoveryPanel({ active = true }: { active?: boolean }) {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [staged, setStaged] = useState<StagedRestore | null>(null);
  const [integrity, setIntegrity] = useState<{ ok: boolean; issues: string[] } | null>(null);
  const [checkingIntegrity, setCheckingIntegrity] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingRestoreId, setConfirmingRestoreId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [summaryErrors, setSummaryErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<Record<string, BackupSummary>>({});

  const refresh = useCallback(async () => {
    try {
      const [backupsResult, stagedResult] = await Promise.all([
        callCore<{ backups: Backup[] }>("recovery.listBackups"),
        callCore<{ staged: StagedRestore | null }>("recovery.getStagedRestore"),
      ]);
      setBackups(backupsResult.backups);
      setStaged(stagedResult.staged);
      setLoadError(null);
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Backups made by an automation or a safety copy while you were elsewhere must be listed when you come back.
  useOnActivate(active, () => void refresh());

  async function runIntegrityCheck() {
    setCheckingIntegrity(true);
    setError(null);
    setIntegrity(null); // an old "all clear" must not stay up beside a failed check
    try {
      const result = await callCore<{ ok: boolean; issues: string[] }>("recovery.checkIntegrity");
      setIntegrity(result);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCheckingIntegrity(false);
    }
  }

  async function createBackup() {
    setCreating(true);
    setError(null);
    setMessage(null);
    try {
      await callCore("recovery.createBackup", {});
      setMessage("Backup created.");
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setCreating(false);
    }
  }

  async function deleteBackup(id: string) {
    setBusyId(id);
    setError(null);
    try {
      await callCore("recovery.deleteBackup", { id });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
      setConfirmingDeleteId(null);
    }
  }

  async function confirmStageRestore(id: string) {
    setBusyId(id);
    setError(null);
    setMessage(null);
    try {
      await callCore("recovery.stageRestore", { id });
      setMessage("Restore staged - it will be applied the next time Tyleax starts.");
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
      setConfirmingRestoreId(null);
    }
  }

  async function cancelStagedRestore() {
    setBusyId("__cancel_staged__");
    setError(null);
    try {
      await callCore("recovery.cancelStagedRestore");
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusyId(null);
    }
  }

  const loadProblem = loadError && (
    <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      <span>{backups === null ? `The backups could not be listed: ${loadError}` : `The list could not be refreshed: ${loadError}`}</span>
      <button onClick={() => void refresh()} className="shrink-0 rounded border border-danger/40 px-2 py-1 text-[11px] hover:bg-danger/10">
        Try again
      </button>
    </div>
  );

  // Not loaded yet: nothing - but a FAILED load must say so (it used to leave a blank panel with no way to back up).
  if (backups === null) return loadProblem ? <div className="mx-auto max-w-3xl px-8 py-8">{loadProblem}</div> : null;

  return (
    <div className="mx-auto max-w-3xl px-8 py-8">
      {loadProblem}
      <p className="mb-6 text-[13px] leading-relaxed text-ink-muted">
        Whole-database backups, separate from Time Machine's per-file undo. Take a backup before
        anything risky, and restore one if something goes wrong - a restore always takes a safety
        copy of what's currently there first, and only applies the next time Tyleax starts.
      </p>

      {message && (
        <div role="status" className="mb-4 rounded-md border border-success/30 bg-success/10 p-3 text-[12px] text-success">
          {message}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      {staged && (
        <div className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[12px] font-medium text-warning">
              <FontAwesomeIcon icon={faTriangleExclamation} className="text-[11px]" />
              Restore staged
            </p>
            <p className="mt-0.5 truncate text-[11px] text-ink-muted">
              {baseName(staged.backupPath)} will replace the current database on next
              launch.
            </p>
          </div>
          <button
            onClick={cancelStagedRestore}
            disabled={busyId === "__cancel_staged__"}
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted transition hover:text-ink disabled:opacity-50"
          >
            <FontAwesomeIcon icon={faBan} className="text-[10px]" />
            Cancel
          </button>
        </div>
      )}

      <div className="mb-8 rounded-lg border border-hairline bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FontAwesomeIcon icon={faShieldHalved} className="text-[13px] text-ink-muted" />
            <p className="text-[13px] font-medium text-ink">Database integrity</p>
          </div>
          <button
            onClick={runIntegrityCheck}
            disabled={checkingIntegrity}
            className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted transition hover:text-ink disabled:opacity-50"
          >
            {checkingIntegrity ? "Checking…" : "Run check"}
          </button>
        </div>
        {integrity && (
          <p
            className={`mt-2.5 flex items-center gap-1.5 text-[12px] ${
              integrity.ok ? "text-success" : "text-danger"
            }`}
          >
            <FontAwesomeIcon icon={integrity.ok ? faCircleCheck : faTriangleExclamation} />
            {integrity.ok ? "No issues found." : integrity.issues.join("; ")}
          </p>
        )}
      </div>

      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[13px] font-medium text-ink">Backups</h2>
        <button
          onClick={createBackup}
          disabled={creating}
          className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-contrast transition hover:opacity-90 disabled:opacity-50"
        >
          <FontAwesomeIcon icon={creating ? faSpinner : faDatabase} className={creating ? "animate-spin text-[10px]" : "text-[10px]"} />
          {creating ? "Creating…" : "Create Backup"}
        </button>
      </div>

      {backups.length === 0 ? (
        <EmptyState
          icon={faDatabase}
          title="No backups yet"
          description="Create a manual backup any time, or add a Database Backup action to an Automation workflow to take them on a schedule."
        />
      ) : (
        <ul className="space-y-2">
          {backups.map((backup) => {
            const isExpanded = expandedId === backup.id;
            const summary = summaries[backup.id];
            return (
              <li key={backup.id} className="rounded-lg border border-hairline bg-surface p-4">
                <div className="mb-2 flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <button
                      onClick={() => {
                        if (isExpanded) {
                          setExpandedId(null);
                        } else {
                          setExpandedId(backup.id);
                          if (!summaries[backup.id]) {
                            setSummaryErrors((p) => {
                              const { [backup.id]: _gone, ...rest } = p;
                              return rest;
                            });
                            callCore<{ summary: BackupSummary }>("recovery.getBackupSummary", { id: backup.id })
                              .then((r) => setSummaries((p) => ({ ...p, [backup.id]: r.summary })))
                              .catch((err) => setSummaryErrors((p) => ({ ...p, [backup.id]: describeError(err) })));
                          }
                        }
                      }}
                      className="flex items-center gap-1.5 text-[12px] font-medium text-ink hover:text-accent"
                    >
                      <FontAwesomeIcon
                        icon={isExpanded ? faChevronDown : faChevronRight}
                        className="text-[9px] text-ink-muted"
                      />
                      {new Date(backup.createdAt).toLocaleString()}
                      <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] font-normal text-ink-muted">
                        {SOURCE_LABEL[backup.source]}
                      </span>
                      {!backup.fileExists && (
                        <span className="rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-normal text-danger">
                          File missing
                        </span>
                      )}
                    </button>
                    <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                      {formatBytes(backup.sizeBytes)} · app {backup.appVersion} · schema v
                      {backup.dbSchemaVersion}
                      {backup.notes ? ` · ${backup.notes}` : ""}
                      {summary && typeof summary._schemaVersion === "number" && (
                        <span> · {Object.keys(summary).filter((k) => !k.startsWith("_")).length} workspace types</span>
                      )}
                    </p>
                  </div>
                </div>

                {isExpanded && !summary && summaryErrors[backup.id] && (
                  <p role="alert" className="mb-3 border-t border-hairline pt-3 text-[11px] text-danger">
                    This backup's contents could not be read: {summaryErrors[backup.id]}
                  </p>
                )}

                {isExpanded && summary && (
                  <div className="mb-3 border-t border-hairline pt-3">
                    <p className="mb-2 text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                      Backup contains
                    </p>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                      {Object.entries(summary).filter(([k]) => !k.startsWith("_")).map(([table, info]) => {
                        const typed = info as { label: string; count: number };
                        const icon = TABLE_ICONS[table] || faDatabase;
                        return (
                          <div key={table} className="flex items-center gap-1.5 text-[11px] text-ink">
                            <FontAwesomeIcon icon={icon} className="w-3 text-ink-muted" />
                            <span className="truncate">{typed.label}</span>
                            <span className="ml-auto font-mono text-ink-muted">{typed.count}</span>
                          </div>
                        );
                      })}
                    </div>
                    {typeof summary._schemaVersion === "number" && (
                      <p className="mt-1.5 text-[10px] text-ink-muted">
                        Schema v{summary._schemaVersion} · Font paths only (no font files stored in backup)
                      </p>
                    )}
                  </div>
                )}

                <div className="flex justify-end gap-1.5">
                  {confirmingRestoreId === backup.id ? (
                    <>
                      <span className="mr-1 self-center text-[11px] text-ink-muted">
                        Replace the current database on next launch?
                      </span>
                      <button
                        onClick={() => setConfirmingRestoreId(null)}
                        className="rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                      >
                        Never mind
                      </button>
                      <button
                        onClick={() => confirmStageRestore(backup.id)}
                        disabled={busyId === backup.id}
                        className="rounded border border-danger/40 px-2 py-1 text-[11px] text-danger hover:bg-danger/10 disabled:opacity-50"
                      >
                        {busyId === backup.id ? "Staging…" : "Yes, stage restore"}
                      </button>
                    </>
                  ) : confirmingDeleteId === backup.id ? (
                    <>
                      <span className="mr-1 self-center text-[11px] text-ink-muted">Delete this backup file for good?</span>
                      <button
                        onClick={() => setConfirmingDeleteId(null)}
                        className="rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink"
                      >
                        Never mind
                      </button>
                      <button
                        onClick={() => deleteBackup(backup.id)}
                        disabled={busyId === backup.id}
                        className="rounded border border-danger/40 px-2 py-1 text-[11px] text-danger hover:bg-danger/10 disabled:opacity-50"
                      >
                        {busyId === backup.id ? "Deleting…" : "Yes, delete"}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          setConfirmingRestoreId(null);
                          setConfirmingDeleteId(backup.id);
                        }}
                        disabled={busyId === backup.id}
                        className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-danger disabled:opacity-50"
                      >
                        <FontAwesomeIcon icon={faTrash} className="text-[9px]" /> Delete
                      </button>
                      <button
                        onClick={() => {
                          setConfirmingDeleteId(null);
                          setConfirmingRestoreId(backup.id);
                        }}
                        disabled={!backup.fileExists || busyId === backup.id}
                        className="flex items-center gap-1 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted hover:text-ink disabled:opacity-50"
                      >
                        <FontAwesomeIcon icon={faRotateLeft} className="text-[9px]" /> Restore
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
