import { useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faTrash,
  faArrowUp,
  faArrowDown,
  faXmark,
  faFloppyDisk,
} from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { ConditionTreeEditor } from "./ConditionEditor";
import { ACTION_LABELS, TRIGGER_LABELS } from "../../core/automationTypes";
import type { ConditionNode, Schedule, Workflow, WorkflowActionSpec } from "../../core/automationTypes";

/** `<input type="datetime-local">` reports whatever the person typed as
 * plain local wall-clock text with no timezone attached - no "Z", no
 * offset. The core engine's scheduler treats a schedule's `runAt` as
 * UTC (see scheduler.py's compute_next_run, and its own docstring on
 * comparing against SQLite's UTC `strftime('now')`), so sending this
 * value straight through fired a "one time, on a date" schedule off by
 * exactly the browser's UTC offset - a schedule set for 9am local time
 * silently ran at 9am UTC instead. These two helpers are the one place
 * that boundary needs crossing, using the platform's own local ⇄ UTC
 * Date conversion rather than hand-rolled offset math (which would
 * need to get DST right too).
 */
function localDatetimeInputToUtcIso(value: string): string | null {
  if (!value) return null;
  const asLocal = new Date(value); // datetime-local strings parse as local time
  if (Number.isNaN(asLocal.getTime())) return null;
  return asLocal.toISOString();
}

function utcIsoToLocalDatetimeInput(value: string): string {
  const asDate = new Date(value);
  if (Number.isNaN(asDate.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${asDate.getFullYear()}-${pad(asDate.getMonth() + 1)}-${pad(asDate.getDate())}` +
    `T${pad(asDate.getHours())}:${pad(asDate.getMinutes())}`
  );
}

/** The machine's IANA zone (e.g. "Asia/Baku"), or "UTC" if the platform
 * can't tell us. New recurring schedules are saved in this zone so "9:00"
 * means 9:00 on the person's own clock. */
const LOCAL_TIMEZONE: string = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

/** Schedules saved before time zones existed carry no `timezone`, and the
 * core runs those as UTC - so that is what they must show as. Reading their
 * saved hour/minute as local would silently move their run time by the
 * person's UTC offset. */
function scheduleTimezoneOf(schedule: Schedule): string {
  const saved = schedule.config.timezone;
  return typeof saved === "string" && saved ? saved : "UTC";
}

const ACTION_CONFIG_FIELDS: Record<
  string,
  { key: string; label: string; type: "text" | "number" | "checkbox" }[]
> = {
  "tag.assign": [
    { key: "fontId", label: "Font ID (blank = triggering font)", type: "text" },
    { key: "tagName", label: "Tag name", type: "text" },
    { key: "category", label: "Category (optional)", type: "text" },
  ],
  "collection.addFont": [
    { key: "fontId", label: "Font ID (blank = triggering font)", type: "text" },
    { key: "collectionId", label: "Collection ID", type: "text" },
  ],
  "job.launch": [
    { key: "jobType", label: "Job type", type: "text" },
    { key: "wait", label: "Wait for it to finish", type: "checkbox" },
  ],
  "library.scan": [{ key: "libraryId", label: "Library ID", type: "text" }],
  "library.computeMeasurements": [{ key: "libraryId", label: "Library ID", type: "text" }],
  "organizer.organizeByFamily": [{ key: "libraryId", label: "Library ID", type: "text" }],
  "font.repair": [
    { key: "fontId", label: "Font ID (blank = triggering font)", type: "text" },
    { key: "replaceOriginal", label: "Replace original file (default: keep it)", type: "checkbox" },
  ],
  "database.backup": [],
  "notification.create": [{ key: "message", label: "Message", type: "text" }],
  "variable.set": [
    { key: "name", label: "Variable name", type: "text" },
    { key: "value", label: "Value", type: "text" },
  ],
  delay: [{ key: "seconds", label: "Seconds (capped at 300)", type: "number" }],
  // The backend raises '"ai.sendPrompt" needs a providerId' / 'needs either a
  // "prompt" or a "promptId"' on every run without these - before this entry
  // existed, the builder offered the action (the dropdown is populated from
  // the backend's own registry) but rendered "No configuration needed." for
  // it, so a workflow could be saved that was guaranteed to fail every run.
  // contextItems/variables are structured data, not single-line text, so
  // (like job.launch's params) they're left to the API rather than faked here.
  "ai.sendPrompt": [
    { key: "providerId", label: "AI provider ID", type: "text" },
    { key: "prompt", label: "Prompt text (or use a saved prompt ID)", type: "text" },
    { key: "promptId", label: "Saved prompt ID (optional)", type: "text" },
    { key: "conversationId", label: "Conversation ID (blank = new conversation)", type: "text" },
  ],
};

interface ActionConfigProps {
  actionType: string;
  config: Record<string, unknown>;
  onChange: (config: Record<string, unknown>) => void;
}

function ActionConfigEditor({ actionType, config, onChange }: ActionConfigProps) {
  const [paramsInvalid, setParamsInvalid] = useState(false);
  if (actionType === "plugin.run") {
    return (
      <div className="space-y-1.5">
        <p className="text-[11px] text-ink-muted">
          Plugin action:{" "}
          <span className="text-ink">
            {String(config.pluginSlug ?? "?")}.{String(config.action ?? "?")}
          </span>
        </p>
        <label className="block text-[11px] text-ink-muted">Params (JSON, optional)</label>
        <textarea
          defaultValue={JSON.stringify(config.params ?? {}, null, 2)}
          onBlur={(e) => {
            try {
              onChange({ ...config, params: JSON.parse(e.target.value || "{}") });
              setParamsInvalid(false);
            } catch {
              // Keep the last good params, but say so - silently ignoring it would let the person save believing it took.
              setParamsInvalid(true);
            }
          }}
          rows={3}
          className="w-full rounded border border-hairline bg-surface px-2 py-1 font-mono text-[11px] text-ink"
        />
        {paramsInvalid && (
          <p role="alert" className="text-[11px] text-danger">
            Not valid JSON - these params will NOT be saved. The previous valid params are kept until this is fixed.
          </p>
        )}
      </div>
    );
  }

  const fields = ACTION_CONFIG_FIELDS[actionType] ?? [];
  if (fields.length === 0) {
    return <p className="text-[11px] text-ink-muted">No configuration needed.</p>;
  }

  return (
    <div className="space-y-1.5">
      {fields.map((field) => (
        <div key={field.key} className="flex items-center gap-2">
          <label className="w-52 shrink-0 text-[11px] text-ink-muted">{field.label}</label>
          {field.type === "checkbox" ? (
            <input
              type="checkbox"
              checked={Boolean(config[field.key])}
              onChange={(e) => onChange({ ...config, [field.key]: e.target.checked })}
            />
          ) : (
            <input
              type={field.type}
              value={(config[field.key] as string | number | undefined) ?? ""}
              onChange={(e) =>
                onChange({
                  ...config,
                  [field.key]: field.type === "number" ? Number(e.target.value) : e.target.value,
                })
              }
              className="flex-1 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
            />
          )}
        </div>
      ))}
    </div>
  );
}

interface Props {
  workflow: Workflow | null;
  onClose: () => void;
  onSaved: () => void;
}

export function WorkflowBuilder({ workflow, onClose, onSaved }: Props) {
  const [name, setName] = useState(workflow?.name ?? "");
  const [description, setDescription] = useState(workflow?.description ?? "");
  const [triggerType, setTriggerType] = useState(workflow?.triggerType ?? "manual");
  const [triggerConfig, setTriggerConfig] = useState<Record<string, unknown>>(workflow?.triggerConfig ?? {});
  const [conditionTree, setConditionTree] = useState<ConditionNode | null>(workflow?.conditionTree ?? null);
  const [actions, setActions] = useState<WorkflowActionSpec[]>(workflow?.actions ?? []);
  const [enabled, setEnabled] = useState(workflow?.enabled ?? true);
  const [triggerTypes, setTriggerTypes] = useState<string[]>([]);
  const [builtinActionTypes, setBuiltinActionTypes] = useState<string[]>([]);
  const [pluginActionTypes, setPluginActionTypes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Once a NEW workflow has been created, "Save" again must update it - never create a second one.
  const [savedWorkflowId, setSavedWorkflowId] = useState<string | null>(workflow?.id ?? null);
  // An existing workflow's schedule must be known before saving, or Save would add a second schedule beside it.
  const [scheduleLoad, setScheduleLoad] = useState<"loading" | "loaded" | "failed">(workflow ? "loading" : "loaded");

  const [scheduleType, setScheduleType] = useState<Schedule["scheduleType"]>("daily");
  const [scheduleHour, setScheduleHour] = useState(9);
  const [scheduleMinute, setScheduleMinute] = useState(0);
  const [scheduleIntervalMinutes, setScheduleIntervalMinutes] = useState(60);
  const [scheduleDayOfWeek, setScheduleDayOfWeek] = useState(0);
  const [scheduleDayOfMonth, setScheduleDayOfMonth] = useState(1);
  const [scheduleRunAt, setScheduleRunAt] = useState("");
  // Zone the daily/weekly/monthly hour & minute are expressed in. New
  // schedules default to the machine's zone; a loaded one keeps its own.
  const [scheduleTimezone, setScheduleTimezone] = useState(LOCAL_TIMEZONE);
  const [existingSchedule, setExistingSchedule] = useState<Schedule | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [triggerRes, actionRes] = await Promise.all([
          callCore<{ triggerTypes: string[] }>("automation.getTriggerTypes"),
          callCore<{ actionTypes: string[]; pluginActionTypes: string[] }>("automation.getActionTypes"),
        ]);
        setTriggerTypes(triggerRes.triggerTypes);
        setBuiltinActionTypes(actionRes.actionTypes);
        setPluginActionTypes(actionRes.pluginActionTypes);
      } catch (err) {
        setError(`The triggers and actions could not be loaded: ${describeError(err)}`);
      }
    })();
  }, []);

  useEffect(() => {
    if (!workflow) return;
    let alive = true;
    setScheduleLoad("loading");
    (async () => {
      let result: { schedules: Schedule[] };
      try {
        result = await callCore<{ schedules: Schedule[] }>("schedule.list", { workflowId: workflow.id });
      } catch (err) {
        if (alive) {
          setScheduleLoad("failed");
          setError(`This workflow's schedule could not be loaded, so it cannot be saved safely: ${describeError(err)}`);
        }
        return;
      }
      if (!alive) return;
      setScheduleLoad("loaded");
      if (result.schedules.length > 0) {
        const s = result.schedules[0];
        setExistingSchedule(s);
        setScheduleType(s.scheduleType);
        setScheduleHour((s.config.hour as number) ?? 9);
        setScheduleMinute((s.config.minute as number) ?? 0);
        setScheduleIntervalMinutes((s.config.intervalMinutes as number) ?? 60);
        setScheduleDayOfWeek((s.config.dayOfWeek as number) ?? 0);
        setScheduleDayOfMonth((s.config.dayOfMonth as number) ?? 1);
        setScheduleRunAt(s.config.runAt ? utcIsoToLocalDatetimeInput(s.config.runAt as string) : "");
        // Only a recurring schedule has a zone of its own; for a one-shot,
        // hourly or interval one, a later switch to "daily" should start
        // from the person's local time, not from a leftover "UTC".
        setScheduleTimezone(
          s.scheduleType === "daily" || s.scheduleType === "weekly" || s.scheduleType === "monthly"
            ? scheduleTimezoneOf(s)
            : LOCAL_TIMEZONE,
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [workflow]);

  function addAction(rawType: string) {
    if (rawType.startsWith("__plugin__:")) {
      const pluginActionId = rawType.slice("__plugin__:".length);
      const [pluginSlug, ...rest] = pluginActionId.split(".");
      setActions([
        ...actions,
        {
          id: `new-${Date.now()}-${Math.random()}`, position: actions.length, type: "plugin.run",
          config: { pluginSlug, action: rest.join("."), params: {} },
        },
      ]);
      return;
    }
    setActions([
      ...actions,
      { id: `new-${Date.now()}-${Math.random()}`, position: actions.length, type: rawType, config: {} },
    ]);
  }

  function updateActionConfig(index: number, config: Record<string, unknown>) {
    const next = [...actions];
    next[index] = { ...next[index], config };
    setActions(next);
  }

  function removeAction(index: number) {
    setActions(actions.filter((_, i) => i !== index));
  }

  function moveAction(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= actions.length) return;
    const next = [...actions];
    [next[index], next[target]] = [next[target], next[index]];
    setActions(next);
  }

  function actionLabel(action: WorkflowActionSpec): string {
    if (action.type === "plugin.run") {
      return `Plugin: ${String(action.config.pluginSlug ?? "?")}.${String(action.config.action ?? "?")}`;
    }
    return ACTION_LABELS[action.type] ?? action.type;
  }

  async function handleSave() {
    if (!name.trim()) {
      setError("Give the workflow a name.");
      return;
    }
    if (actions.length === 0) {
      setError("Add at least one action.");
      return;
    }
    if (triggerType === "scheduled" && scheduleType === "specific_date" && !scheduleRunAt) {
      setError("Pick a date and time for this schedule.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = {
        name,
        description: description || null,
        triggerType,
        triggerConfig,
        conditionTree,
        enabled,
        actions: actions.map((a) => ({ type: a.type, config: a.config })),
      };
      const saved = savedWorkflowId
        ? await callCore<Workflow>("workflow.update", { id: savedWorkflowId, ...payload })
        : await callCore<Workflow>("workflow.create", payload);
      setSavedWorkflowId(saved.id ?? savedWorkflowId);

      if (triggerType === "scheduled") {
        const config: Record<string, unknown> =
          scheduleType === "interval"
            ? { intervalMinutes: scheduleIntervalMinutes }
            : scheduleType === "specific_date"
              ? { runAt: localDatetimeInputToUtcIso(scheduleRunAt) }
              : scheduleType === "startup"
                ? {}
                : scheduleType === "weekly"
                  ? { dayOfWeek: scheduleDayOfWeek, hour: scheduleHour, minute: scheduleMinute, timezone: scheduleTimezone }
                  : scheduleType === "monthly"
                    ? { dayOfMonth: scheduleDayOfMonth, hour: scheduleHour, minute: scheduleMinute, timezone: scheduleTimezone }
                    : scheduleType === "daily"
                      ? { hour: scheduleHour, minute: scheduleMinute, timezone: scheduleTimezone }
                      : { hour: scheduleHour, minute: scheduleMinute };
        // Delete-and-recreate rather than a separate update endpoint -
        // a schedule's config shape depends entirely on its type, so
        // there's nothing a partial update would sensibly merge.
        if (existingSchedule) {
          await callCore("schedule.delete", { id: existingSchedule.id });
          setExistingSchedule(null); // gone - a retry after a later failure must not try to delete it again
        }
        await callCore("schedule.create", { workflowId: saved.id, scheduleType, config });
      }

      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-base/70 p-6">
      <div className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-lg border border-hairline bg-surface p-6">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-ink">{workflow ? "Edit workflow" : "New workflow"}</h2>
          <button onClick={onClose} className="text-ink-muted hover:text-ink" aria-label="Close">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-danger/30 bg-elevated p-2.5 text-[12px] text-danger">
            {error}
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Auto-tag new imports"
              className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink placeholder:text-ink-muted"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Description (optional)</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Trigger</label>
            <select
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value)}
              className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink"
            >
              {triggerTypes.map((t) => (
                <option key={t} value={t}>
                  {TRIGGER_LABELS[t] ?? t}
                </option>
              ))}
            </select>
          </div>

          {(triggerType === "job.completed" || triggerType === "job.failed") && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">Limit to job type (optional)</label>
              <input
                value={(triggerConfig.jobType as string) ?? ""}
                onChange={(e) => setTriggerConfig({ ...triggerConfig, jobType: e.target.value || undefined })}
                placeholder="e.g. library.scan - leave blank for any job"
                className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink placeholder:text-ink-muted"
              />
            </div>
          )}

          {triggerType === "scheduled" && (
            <div className="rounded-md border border-hairline bg-elevated p-3">
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">Schedule</label>
              <select
                value={scheduleType}
                onChange={(e) => setScheduleType(e.target.value as Schedule["scheduleType"])}
                className="mb-2 w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
              >
                <option value="hourly">Hourly</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="interval">Every N minutes</option>
                <option value="specific_date">One time, on a date</option>
                <option value="startup">When Tyleax starts</option>
              </select>

              {scheduleType === "interval" && (
                <label className="flex items-center gap-2 text-[12px] text-ink">
                  Every
                  <input
                    type="number" min={1} value={scheduleIntervalMinutes}
                    onChange={(e) => setScheduleIntervalMinutes(Number(e.target.value))}
                    className="w-20 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                  />
                  minutes
                </label>
              )}

              {scheduleType === "specific_date" && (
                <input
                  type="datetime-local"
                  value={scheduleRunAt}
                  onChange={(e) => setScheduleRunAt(e.target.value)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              )}

              {scheduleType === "startup" && (
                <p className="text-[11px] text-ink-muted">Runs once, each time Tyleax starts up.</p>
              )}

              {(scheduleType === "hourly" ||
                scheduleType === "daily" ||
                scheduleType === "weekly" ||
                scheduleType === "monthly") && (
                <div className="flex flex-wrap items-center gap-2">
                  {scheduleType === "weekly" && (
                    <select
                      value={scheduleDayOfWeek}
                      onChange={(e) => setScheduleDayOfWeek(Number(e.target.value))}
                      className="rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                    >
                      {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(
                        (d, i) => (
                          <option key={d} value={i}>
                            {d}
                          </option>
                        ),
                      )}
                    </select>
                  )}
                  {scheduleType === "monthly" && (
                    <label className="flex items-center gap-1.5 text-[12px] text-ink">
                      Day
                      <input
                        type="number" min={1} max={31} value={scheduleDayOfMonth}
                        onChange={(e) => setScheduleDayOfMonth(Number(e.target.value))}
                        className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                      />
                    </label>
                  )}
                  {scheduleType !== "hourly" && (
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] text-ink-muted">at</span>
                      <input
                        type="number" min={0} max={23} value={scheduleHour}
                        onChange={(e) => setScheduleHour(Number(e.target.value))}
                        className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                      />
                      <span className="text-ink-muted">:</span>
                      <input
                        type="number" min={0} max={59} value={scheduleMinute}
                        onChange={(e) => setScheduleMinute(Number(e.target.value))}
                        className="w-16 rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                      />
                      <select
                        value={scheduleTimezone}
                        onChange={(e) => setScheduleTimezone(e.target.value)}
                        aria-label="Time zone"
                        className="rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                      >
                        <option value={LOCAL_TIMEZONE}>
                          {LOCAL_TIMEZONE === "UTC" ? "UTC" : `Local time (${LOCAL_TIMEZONE})`}
                        </option>
                        {LOCAL_TIMEZONE !== "UTC" && <option value="UTC">UTC</option>}
                        {scheduleTimezone !== LOCAL_TIMEZONE && scheduleTimezone !== "UTC" && (
                          <option value={scheduleTimezone}>{scheduleTimezone}</option>
                        )}
                      </select>
                    </div>
                  )}
                </div>
              )}
              {(scheduleType === "daily" || scheduleType === "weekly" || scheduleType === "monthly") &&
                scheduleTimezone === "UTC" &&
                LOCAL_TIMEZONE !== "UTC" && (
                  <p className="text-[11px] text-ink-muted">
                    This time is in UTC, not your local time ({LOCAL_TIMEZONE}). Choose “Local time” above to use
                    your own clock - the hour and minute you typed are kept as they are.
                  </p>
                )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Conditions</label>
            <ConditionTreeEditor tree={conditionTree} onChange={setConditionTree} />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Actions</label>
            <div className="space-y-2">
              {actions.map((action, i) => (
                <div key={action.id} className="rounded-md border border-hairline bg-elevated p-2.5">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[12px] font-medium text-ink">
                      {i + 1}. {actionLabel(action)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => moveAction(i, -1)}
                        disabled={i === 0}
                        className="text-ink-muted hover:text-ink disabled:opacity-30"
                        aria-label="Move up"
                      >
                        <FontAwesomeIcon icon={faArrowUp} className="text-[10px]" />
                      </button>
                      <button
                        onClick={() => moveAction(i, 1)}
                        disabled={i === actions.length - 1}
                        className="text-ink-muted hover:text-ink disabled:opacity-30"
                        aria-label="Move down"
                      >
                        <FontAwesomeIcon icon={faArrowDown} className="text-[10px]" />
                      </button>
                      <button
                        onClick={() => removeAction(i)}
                        className="text-ink-muted hover:text-danger"
                        aria-label="Remove action"
                      >
                        <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                      </button>
                    </div>
                  </div>
                  <ActionConfigEditor
                    actionType={action.type}
                    config={action.config}
                    onChange={(config) => updateActionConfig(i, config)}
                  />
                </div>
              ))}
            </div>

            <select
              value=""
              onChange={(e) => {
                if (e.target.value) addAction(e.target.value);
              }}
              className="mt-2 w-full rounded-md border border-dashed border-hairline bg-transparent px-2.5 py-1.5 text-[12px] text-ink-muted"
            >
              <option value="">Add an action…</option>
              <optgroup label="Built-in">
                {builtinActionTypes.map((t) => (
                  <option key={t} value={t}>
                    {ACTION_LABELS[t] ?? t}
                  </option>
                ))}
              </optgroup>
              {pluginActionTypes.length > 0 && (
                <optgroup label="Plugins">
                  {pluginActionTypes.map((t) => (
                    <option key={t} value={`__plugin__:${t}`}>
                      {t}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          <label className="flex items-center gap-2 text-[12px] text-ink">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Enabled
          </label>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || (workflow != null && scheduleLoad !== "loaded")}
            className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
          >
            <FontAwesomeIcon icon={faFloppyDisk} className="text-[10px]" />
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
