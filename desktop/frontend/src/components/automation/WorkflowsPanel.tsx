import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faBolt,
  faCaretDown,
  faCaretRight,
  faCircleCheck,
  faCircleXmark,
  faClockRotateLeft,
  faPen,
  faPlay,
  faPlus,
  faSpinner,
  faTrash,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { TRIGGER_LABELS, type Workflow, type WorkflowRun, type WorkflowRunStep } from "../../core/automationTypes";

const STATUS_COLOR: Record<string, string> = {
  complete: "text-success",
  failed: "text-danger",
  cancelled: "text-ink-muted",
  running: "text-info",
  queued: "text-ink-muted",
};

export function WorkflowsPanel() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [steps, setSteps] = useState<WorkflowRunStep[]>([]);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState<Workflow | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Refs, so an answer that arrives after you have moved on can tell, and is thrown away.
  const expandedRef = useRef<string | null>(null);
  const expandedRunRef = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ workflows: Workflow[] }>("workflow.list");
      setWorkflows(result.workflows);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  const refreshRunsFor = useCallback(async (workflowId: string) => {
    try {
      const result = await callCore<{ runs: WorkflowRun[] }>("workflow.getRuns", { workflowId, limit: 10 });
      if (expandedRef.current === workflowId) setRuns(result.runs);
    } catch (err) {
      if (expandedRef.current === workflowId) {
        setRuns([]);
        setError(describeError(err));
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    // A finished job may be a run of the workflow that is open: its history must catch up too.
    const onJobEnded = () => {
      void refresh();
      if (expandedRef.current) void refreshRunsFor(expandedRef.current);
    };
    const unlisten = onCoreEvent("job.completed", onJobEnded);
    const unlistenFailed = onCoreEvent("job.failed", onJobEnded);
    return () => {
      unlisten.then((f) => f());
      unlistenFailed.then((f) => f());
    };
  }, [refresh, refreshRunsFor]);

  async function toggleExpanded(workflow: Workflow) {
    setError(null);
    expandedRunRef.current = null;
    setExpandedRunId(null);
    setSteps([]);
    setRuns([]); // never show another workflow's runs under this one while they load
    if (expandedId === workflow.id) {
      expandedRef.current = null;
      setExpandedId(null);
      return;
    }
    expandedRef.current = workflow.id;
    setExpandedId(workflow.id);
    await refreshRunsFor(workflow.id);
  }

  async function toggleRun(run: WorkflowRun) {
    setSteps([]); // nor the previous run's steps
    if (expandedRunId === run.id) {
      expandedRunRef.current = null;
      setExpandedRunId(null);
      return;
    }
    expandedRunRef.current = run.id;
    setExpandedRunId(run.id);
    try {
      const result = await callCore<{ steps: WorkflowRunStep[] }>("workflow.getRunSteps", { runId: run.id });
      if (expandedRunRef.current === run.id) setSteps(result.steps);
    } catch (err) {
      if (expandedRunRef.current === run.id) setError(describeError(err));
    }
  }

  async function handleRunNow(workflow: Workflow) {
    setRunningId(workflow.id);
    setError(null);
    try {
      await callCore("workflow.run", { id: workflow.id });
      if (expandedId === workflow.id) await refreshRunsFor(workflow.id);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRunningId(null);
    }
  }

  async function handleToggleEnabled(workflow: Workflow) {
    setError(null);
    try {
      await callCore("workflow.update", {
        id: workflow.id,
        name: workflow.name,
        description: workflow.description,
        triggerType: workflow.triggerType,
        triggerConfig: workflow.triggerConfig,
        conditionTree: workflow.conditionTree,
        actions: workflow.actions.map((a) => ({ type: a.type, config: a.config })),
        enabled: !workflow.enabled,
      });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDelete(workflow: Workflow) {
    if (!confirm(`Delete "${workflow.name}"? This also removes its run history and any schedule.`)) return;
    setError(null);
    try {
      await callCore("workflow.delete", { id: workflow.id });
      if (expandedId === workflow.id) {
        expandedRef.current = null;
        setExpandedId(null);
      }
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  const banner = error && (
    <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      {error}
    </p>
  );

  const builder = builderOpen && (
    <WorkflowBuilder
      workflow={editingWorkflow}
      onClose={() => setBuilderOpen(false)}
      onSaved={() => {
        setBuilderOpen(false);
        refresh();
      }}
    />
  );

  if (workflows.length === 0) {
    return (
      <>
        {banner && <div className="mx-auto max-w-2xl px-8 pt-8">{banner}</div>}
        <EmptyState
          icon={faBolt}
          title="No workflows yet"
          description="Automation reacts to library events - a font added, a job finishing, a schedule - with conditions and actions you define, so repetitive work happens without clicking through it every time."
          action={
            <button
              onClick={() => {
                setEditingWorkflow(null);
                setBuilderOpen(true);
              }}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> New Workflow
            </button>
          }
        />
        {builder}
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink">Workflows</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            Rules that react to library events, jobs, or a schedule - with your conditions and actions.
          </p>
        </div>
        <button
          onClick={() => {
            setEditingWorkflow(null);
            setBuilderOpen(true);
          }}
          className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> New Workflow
        </button>
      </header>

      {banner}

      <ul className="space-y-2.5">
        {workflows.map((workflow) => (
          <li key={workflow.id} className="rounded-lg border border-hairline bg-surface">
            <div className="flex items-center justify-between p-4">
              <button onClick={() => toggleExpanded(workflow)} className="flex flex-1 items-center gap-2.5 text-left">
                <FontAwesomeIcon
                  icon={expandedId === workflow.id ? faCaretDown : faCaretRight}
                  className="text-[10px] text-ink-muted"
                />
                <div>
                  <p className="text-[13px] font-medium text-ink">{workflow.name}</p>
                  <p className="text-[11px] text-ink-muted">
                    {TRIGGER_LABELS[workflow.triggerType] ?? workflow.triggerType} · {workflow.actions.length} action
                    {workflow.actions.length === 1 ? "" : "s"}
                  </p>
                </div>
              </button>
              <div className="flex items-center gap-1.5">
                <label className="mr-1.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
                  <input type="checkbox" checked={workflow.enabled} onChange={() => handleToggleEnabled(workflow)} />
                  Enabled
                </label>
                <button
                  onClick={() => handleRunNow(workflow)}
                  disabled={runningId === workflow.id}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-accent disabled:opacity-50"
                  aria-label="Run now"
                >
                  <FontAwesomeIcon
                    icon={runningId === workflow.id ? faSpinner : faPlay}
                    spin={runningId === workflow.id}
                    className="text-[11px]"
                  />
                </button>
                <button
                  onClick={() => {
                    setEditingWorkflow(workflow);
                    setBuilderOpen(true);
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                  aria-label="Edit"
                >
                  <FontAwesomeIcon icon={faPen} className="text-[11px]" />
                </button>
                <button
                  onClick={() => handleDelete(workflow)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-danger"
                  aria-label="Delete"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[11px]" />
                </button>
              </div>
            </div>

            {expandedId === workflow.id && (
              <div className="border-t border-hairline p-4">
                <p className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
                  <FontAwesomeIcon icon={faClockRotateLeft} className="text-[10px]" /> Recent runs
                </p>
                {runs.length === 0 ? (
                  <p className="text-[12px] text-ink-muted">No runs yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {runs.map((run) => (
                      <li key={run.id} className="rounded-md border border-hairline bg-elevated">
                        <button
                          onClick={() => toggleRun(run)}
                          className="flex w-full items-center justify-between p-2.5 text-left"
                        >
                          <span className="flex items-center gap-2 text-[12px] text-ink">
                            <FontAwesomeIcon
                              icon={expandedRunId === run.id ? faCaretDown : faCaretRight}
                              className="text-[9px] text-ink-muted"
                            />
                            <FontAwesomeIcon
                              icon={
                                run.status === "complete"
                                  ? faCircleCheck
                                  : run.status === "failed"
                                    ? faCircleXmark
                                    : faSpinner
                              }
                              spin={run.status === "running" || run.status === "queued"}
                              className={`text-[11px] ${STATUS_COLOR[run.status] ?? "text-ink-muted"}`}
                            />
                            {new Date(run.startedAt).toLocaleString()} · {run.triggerSource}
                          </span>
                          <span className={`text-[11px] ${STATUS_COLOR[run.status] ?? "text-ink-muted"}`}>
                            {run.status}
                          </span>
                        </button>
                        {expandedRunId === run.id && (
                          <div className="space-y-1.5 border-t border-hairline p-2.5">
                            {run.error && <p className="text-[11px] text-danger">{run.error}</p>}
                            {steps.length === 0 ? (
                              <p className="text-[11px] text-ink-muted">No steps recorded.</p>
                            ) : (
                              steps.map((step) => (
                                <div key={step.id} className="rounded border border-hairline bg-surface p-2 text-[11px]">
                                  <div className="flex items-center justify-between">
                                    <span className="font-medium text-ink">
                                      {step.stepIndex}. {step.type === "condition" ? "Check conditions" : step.label}
                                      {step.entityId && (
                                        <span className="ml-1 text-ink-muted">({step.entityId.slice(0, 8)})</span>
                                      )}
                                    </span>
                                    <span className={STATUS_COLOR[step.status] ?? "text-ink-muted"}>{step.status}</span>
                                  </div>
                                  {step.error && <p className="mt-1 text-danger">{step.error}</p>}
                                  {step.output != null && (
                                    <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-ink-muted">
                                      {JSON.stringify(step.output, null, 2)}
                                    </pre>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      {builder}
    </div>
  );
}
