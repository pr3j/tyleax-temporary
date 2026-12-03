import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCircle } from "@fortawesome/free-solid-svg-icons";
import type { ConnectionState } from "../../core/useCoreConnection";

const CONFIG: Record<ConnectionState, { color: string; label: string }> = {
  connecting: { color: "text-warning", label: "Connecting…" },
  connected: { color: "text-success", label: "Connected" },
  error: { color: "text-danger", label: "Disconnected" },
};

export function StatusPill({ state }: { state: ConnectionState }) {
  const config = CONFIG[state];
  return (
    <span className={`flex items-center gap-1.5 text-[11px] font-medium ${config.color}`}>
      <FontAwesomeIcon icon={faCircle} className="text-[6px]" />
      {config.label}
    </span>
  );
}
