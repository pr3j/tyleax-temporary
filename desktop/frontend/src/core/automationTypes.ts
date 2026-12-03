/**
 * Shared types for Stage 8 (Automation) - mirrors what
 * core/engine/methods/automation.py and plugins.py actually return,
 * field for field, so a shape mismatch shows up as a TypeScript error
 * here rather than a silent `undefined` somewhere in a component.
 */

export interface WorkflowActionSpec {
  id: string;
  position: number;
  type: string;
  config: Record<string, unknown>;
}

/** Mirrors core/automation/conditions.py's tree shape exactly - a node
 * is either a group (`op` + `children`) or a leaf (`field` + `operator`
 * + `value`), nested to any depth. */
export interface ConditionNode {
  op?: "and" | "or" | "not";
  children?: ConditionNode[];
  field?: string;
  operator?: "eq" | "neq" | "lt" | "lte" | "gt" | "gte" | "contains" | "in";
  value?: unknown;
}

export interface Workflow {
  id: string;
  name: string;
  description: string | null;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  conditionTree: ConditionNode | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  actions: WorkflowActionSpec[];
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  status: "queued" | "running" | "complete" | "failed" | "cancelled";
  triggerSource: "manual" | "event" | "schedule";
  triggerPayload: Record<string, unknown>;
  triggerDepth: number;
  jobId: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface WorkflowRunStep {
  id: string;
  stepIndex: number;
  type: "condition" | "action";
  label: string;
  entityId: string | null;
  status: "running" | "complete" | "failed" | "skipped";
  input: unknown;
  output: unknown;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface Schedule {
  id: string;
  workflowId: string;
  scheduleType: "hourly" | "daily" | "weekly" | "monthly" | "interval" | "specific_date" | "startup";
  config: Record<string, unknown>;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
}

export interface PluginInfo {
  id: string;
  slug: string;
  name: string;
  version: string;
  author: string | null;
  description: string | null;
  permissionsRequested: string[];
  permissionsGranted: string[];
  enabled: boolean;
  loadError: string | null;
  installedAt: string;
}

/** automation.getTriggerTypes / automation.getActionTypes are the
 * single source of truth for what a workflow can be built from - the
 * builder never hardcodes its own copy of either list. */
export const TRIGGER_LABELS: Record<string, string> = {
  manual: "Manual (Run Now)",
  scheduled: "On a Schedule",
  "library.scanCompleted": "Library Scan Completed",
  "font.added": "Font Added",
  "job.completed": "Background Job Finished",
  "job.failed": "Background Job Failed",
  "classification.tagged": "Font Tagged",
  "project.created": "Project Created",
  "comparison.created": "Comparison Saved",
  "moodboard.created": "Moodboard Created",
  "brandsystem.created": "Brand System Created",
  "application.started": "Application Started",
};

export const ACTION_LABELS: Record<string, string> = {
  "tag.assign": "Assign Tag",
  "collection.addFont": "Add to Collection",
  "job.launch": "Launch Background Job",
  "library.scan": "Scan Library",
  "library.computeMeasurements": "Compute Measurements",
  "organizer.organizeByFamily": "Organize by Family",
  "font.repair": "Repair Font",
  "database.backup": "Back Up Database",
  "notification.create": "Show Notification",
  "variable.set": "Set Variable",
  delay: "Delay",
  "plugin.run": "Run Plugin Action",
  "ai.sendPrompt": "Send AI Prompt",
};
