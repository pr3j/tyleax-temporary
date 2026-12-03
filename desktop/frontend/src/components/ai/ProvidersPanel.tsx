import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faKey, faPen, faPlus, faTrash, faWandMagicSparkles } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import { ProviderForm } from "./ProviderForm";
import { PROVIDER_TYPE_LABELS, type AIProvider } from "../../core/aiTypes";

export function ProvidersPanel() {
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AIProvider | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ providers: AIProvider[] }>("provider.list");
      setProviders(result.providers);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function handleToggleEnabled(provider: AIProvider) {
    try {
      await callCore("provider.update", { id: provider.id, name: provider.name, providerType: provider.providerType, apiBaseUrl: provider.apiBaseUrl, model: provider.model, enabled: !provider.enabled });
      setError(null);
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDelete(provider: AIProvider) {
    if (!confirm(`Remove "${provider.name}"? Its API key will be deleted too.`)) return;
    try {
      await callCore("provider.delete", { id: provider.id });
      setError(null);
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

  const form = formOpen && (
    <ProviderForm
      provider={editing}
      onClose={() => setFormOpen(false)}
      onSaved={() => {
        setFormOpen(false);
        refresh();
      }}
    />
  );

  if (providers.length === 0) {
    return (
      <>
        {banner && <div className="mx-auto max-w-2xl px-8 pt-8">{banner}</div>}
        <EmptyState
          icon={faWandMagicSparkles}
          title="No AI providers connected"
          description="Tyleax doesn't include its own language model - connect an OpenAI-compatible endpoint or Anthropic to use AI features. Everything else in Tyleax works fully offline without this."
          action={
            <button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> Add Provider
            </button>
          }
        />
        {form}
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink">AI Providers</h1>
          <p className="mt-1 text-[13px] text-ink-muted">Bring your own provider - nothing is sent anywhere unless you ask.</p>
        </div>
        <button
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
          className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> Add Provider
        </button>
      </header>

      {banner}

      <ul className="space-y-2.5">
        {providers.map((provider) => (
          <li key={provider.id} className="flex items-center justify-between rounded-lg border border-hairline bg-surface p-4">
            <div>
              <p className="flex items-center gap-2 text-[13px] font-medium text-ink">
                {provider.name}
                {provider.hasApiKey && <FontAwesomeIcon icon={faKey} className="text-[10px] text-ink-muted" title="API key set" />}
              </p>
              <p className="text-[11px] text-ink-muted">
                {PROVIDER_TYPE_LABELS[provider.providerType]?.split(" (")[0] ?? provider.providerType} · {provider.model}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="mr-1.5 flex items-center gap-1.5 text-[11px] text-ink-muted">
                <input type="checkbox" checked={provider.enabled} onChange={() => handleToggleEnabled(provider)} />
                Enabled
              </label>
              <button
                onClick={() => {
                  setEditing(provider);
                  setFormOpen(true);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                aria-label="Edit"
              >
                <FontAwesomeIcon icon={faPen} className="text-[11px]" />
              </button>
              <button
                onClick={() => handleDelete(provider)}
                className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-danger"
                aria-label="Delete"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[11px]" />
              </button>
            </div>
          </li>
        ))}
      </ul>

      {form}
    </div>
  );
}
