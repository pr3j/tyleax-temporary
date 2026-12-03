import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faBolt, faGaugeHigh, faPuzzlePiece } from "@fortawesome/free-solid-svg-icons";
import { WorkflowsPanel } from "../components/automation/WorkflowsPanel";
import { JobsPanel } from "../components/automation/JobsPanel";
import { PluginsPanel } from "../components/automation/PluginsPanel";

type Tab = "workflows" | "jobs" | "plugins";

const TABS: { id: Tab; label: string; icon: typeof faBolt }[] = [
  { id: "workflows", label: "Workflows", icon: faBolt },
  { id: "jobs", label: "Jobs", icon: faGaugeHigh },
  { id: "plugins", label: "Plugins", icon: faPuzzlePiece },
];

/**
 * Stage 8 - Automation. Workflow Builder, Job Monitor, and Plugin
 * Manager each get their own panel rather than one dense screen;
 * Scheduler and Visual Debugger aren't separate tabs - a schedule is
 * always attached to one workflow (configured inline in the builder),
 * and a run's step-by-step trace lives inline under that workflow's
 * own run history, not as its own top-level destination.
 */
export function Automation() {
  const [tab, setTab] = useState<Tab>("workflows");

  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-center border-b border-hairline">
        <nav role="tablist" aria-label="Automation sections" className="flex gap-1 px-8 pt-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`automation-panel-${t.id}`}
              id={`automation-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 rounded-t-md px-3 py-2 text-[12px] font-medium transition-colors ${
                tab === t.id
                  ? "border-b-2 border-accent text-ink"
                  : "border-b-2 border-transparent text-ink-muted hover:text-ink"
              }`}
            >
              <FontAwesomeIcon icon={t.icon} className="text-[10px]" />
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      <div
        className="flex-1 overflow-y-auto"
        role="tabpanel"
        id={`automation-panel-${tab}`}
        aria-labelledby={`automation-tab-${tab}`}
      >
        {tab === "workflows" && <WorkflowsPanel />}
        {tab === "jobs" && <JobsPanel />}
        {tab === "plugins" && <PluginsPanel />}
      </div>
    </div>
  );
}
