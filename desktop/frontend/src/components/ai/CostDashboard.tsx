import { useCallback, useEffect, useState } from "react";
import { faChartPie } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import type { UsageSummary } from "../../core/aiTypes";

function formatCents(cents: number | null): string {
  if (cents == null) return "-";
  return `$${(cents / 100).toFixed(2)}`;
}

export function CostDashboard() {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Polled every 15 s. A refresh that fails keeps the figures already on screen and says so.
  const refresh = useCallback(async () => {
    try {
      const result = await callCore<UsageSummary>("ai.getUsageSummary");
      setSummary(result);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 15000);
    return () => clearInterval(interval);
  }, [refresh]);

  const notice = error && (
    <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      {summary ? `The figures could not be refreshed: ${error}` : `The usage summary could not be loaded: ${error}`}
    </p>
  );

  if (!summary) return notice ? <div className="mx-auto max-w-2xl px-8 py-8">{notice}</div> : null;

  if (summary.requestsToday === 0 && summary.byProvider.length === 0) {
    return (
      <>
        {notice && <div className="mx-auto max-w-2xl px-8 pt-8">{notice}</div>}
        <EmptyState
          icon={faChartPie}
          title="No requests today"
          description="Once you send a message, requests, tokens, and an estimated cost (for providers with pricing configured) show up here."
        />
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      {notice}
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-ink">Cost Dashboard</h1>
        <p className="mt-1 text-[13px] text-ink-muted">Today's usage across every provider.</p>
      </header>

      <div className="mb-6 grid grid-cols-3 gap-3">
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="text-[11px] text-ink-muted">Requests today</p>
          <p className="mt-1 text-xl font-semibold text-ink">{summary.requestsToday}</p>
        </div>
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="text-[11px] text-ink-muted">Tokens today</p>
          <p className="mt-1 text-xl font-semibold text-ink">
            {(summary.inputTokensToday + summary.outputTokensToday).toLocaleString()}
          </p>
        </div>
        <div className="rounded-lg border border-hairline bg-surface p-4">
          <p className="text-[11px] text-ink-muted">Estimated cost today</p>
          <p className="mt-1 text-xl font-semibold text-ink">{formatCents(summary.estimatedCostCentsToday)}</p>
        </div>
      </div>

      <h2 className="mb-2 text-[12px] font-medium text-ink-muted">By provider</h2>
      <ul className="space-y-2">
        {summary.byProvider.map((p) => (
          <li key={p.providerId} className="flex items-center justify-between rounded-lg border border-hairline bg-surface p-3">
            <div>
              <p className="text-[13px] text-ink">{p.providerName}</p>
              <p className="text-[11px] text-ink-muted">{p.model} · {p.requests} request{p.requests === 1 ? "" : "s"}</p>
            </div>
            <div className="text-right">
              <p className="text-[13px] text-ink">{formatCents(p.costCents)}</p>
              <p className="text-[11px] text-ink-muted">{p.tokens.toLocaleString()} tokens</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
