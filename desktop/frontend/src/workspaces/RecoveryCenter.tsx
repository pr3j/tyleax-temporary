import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faClockRotateLeft, faShieldHalved } from "@fortawesome/free-solid-svg-icons";
import { TimeMachinePanel } from "../components/recovery/TimeMachinePanel";
import { DisasterRecoveryPanel } from "../components/recovery/DisasterRecoveryPanel";

type Tab = "time-machine" | "disaster-recovery";

const TABS: { id: Tab; label: string; icon: typeof faClockRotateLeft }[] = [
  { id: "time-machine", label: "Time Machine", icon: faClockRotateLeft },
  { id: "disaster-recovery", label: "Disaster Recovery", icon: faShieldHalved },
];

/**
 * Stage 7 shipped this as Time Machine alone - undo for individual file
 * operations. Stage 10 adds Disaster Recovery (whole-database backup,
 * restore, integrity checking) as a second tab rather than folding it
 * into the same screen, following the same split Automation.tsx already
 * uses for Workflows/Jobs/Plugins: related but genuinely different
 * concerns, each get their own tab instead of one increasingly dense one.
 */
/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function RecoveryCenter({ active = true }: { active?: boolean }) {
  const [tab, setTab] = useState<Tab>("time-machine");

  return (
    <div className="flex h-full flex-col">
      <header className="border-b border-hairline px-8 pt-6">
        <h1 className="text-lg font-semibold text-ink">Recovery Center</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Undo a single file operation, or back up and restore the whole database.
        </p>

        <nav role="tablist" aria-label="Recovery Center sections" className="mt-4 flex gap-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`recovery-panel-${t.id}`}
              id={`recovery-tab-${t.id}`}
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
      </header>

      <div
        className="flex-1 overflow-y-auto"
        role="tabpanel"
        id={`recovery-panel-${tab}`}
        aria-labelledby={`recovery-tab-${tab}`}
      >
        {tab === "time-machine" && <TimeMachinePanel active={active} />}
        {tab === "disaster-recovery" && <DisasterRecoveryPanel active={active} />}
      </div>
    </div>
  );
}
