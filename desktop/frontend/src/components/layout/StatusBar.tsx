import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCircleNotch } from "@fortawesome/free-solid-svg-icons";
import { useCoreConnection } from "../../core/useCoreConnection";
import { useJobs } from "../../core/useJobs";
import { StatusPill } from "../ui/StatusPill";

export function StatusBar() {
  const { state, info } = useCoreConnection();
  const { active } = useJobs();

  return (
    <footer className="flex h-6 shrink-0 items-center justify-between border-t border-hairline bg-surface px-3 text-[11px] text-ink-muted">
      {active.length === 0 ? (
        <span>No background tasks</span>
      ) : (
        <span className="flex items-center gap-1.5">
          <FontAwesomeIcon icon={faCircleNotch} className="animate-spin text-accent" />
          {active[0].message ?? active[0].jobType}
          {active.length > 1 && ` (+${active.length - 1} more)`}
        </span>
      )}
      <div className="flex items-center gap-4">
        {info && <span className="font-mono">{info.tableCounts.fonts} fonts indexed</span>}
        <StatusPill state={state} />
      </div>
    </footer>
  );
}
