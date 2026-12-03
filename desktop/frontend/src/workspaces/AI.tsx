import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faBookOpen, faChartPie, faCommentDots, faPlug } from "@fortawesome/free-solid-svg-icons";
import { ProvidersPanel } from "../components/ai/ProvidersPanel";
import { ConversationsPanel } from "../components/ai/ConversationsPanel";
import { PromptsPanel } from "../components/ai/PromptsPanel";
import { CostDashboard } from "../components/ai/CostDashboard";

type Tab = "conversations" | "providers" | "prompts" | "cost";

const TABS: { id: Tab; label: string; icon: typeof faPlug }[] = [
  { id: "conversations", label: "Conversations", icon: faCommentDots },
  { id: "providers", label: "Providers", icon: faPlug },
  { id: "prompts", label: "Prompt Library", icon: faBookOpen },
  { id: "cost", label: "Cost Dashboard", icon: faChartPie },
];

/**
 * Stage 9 - AI. Part 10's governing principle, worth repeating here
 * since it shapes every panel: Tyleax works completely offline without
 * this workspace. Nothing here runs unless a person explicitly adds a
 * provider, explicitly builds context for a message, and explicitly
 * sends it - no background requests, no silent context gathering.
 */
export function AI() {
  const [tab, setTab] = useState<Tab>("conversations");

  return (
    <div className="flex h-full flex-col">
      <div className="flex justify-center border-b border-hairline">
        <nav role="tablist" aria-label="AI sections" className="flex gap-1 px-8 pt-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`ai-panel-${t.id}`}
              id={`ai-tab-${t.id}`}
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
        id={`ai-panel-${tab}`}
        aria-labelledby={`ai-tab-${tab}`}
      >
        {tab === "conversations" && <ConversationsPanel />}
        {tab === "providers" && <ProvidersPanel />}
        {tab === "prompts" && <PromptsPanel />}
        {tab === "cost" && <CostDashboard />}
      </div>
    </div>
  );
}
