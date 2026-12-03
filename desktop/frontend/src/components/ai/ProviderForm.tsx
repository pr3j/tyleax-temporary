import { useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faCircleCheck, faCircleXmark, faPlugCirclePlus, faSpinner, faXmark } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import {
  PROVIDER_TYPE_LABELS,
  PROVIDER_PRESETS,
  isLocalProviderType,
  type AIProvider,
} from "../../core/aiTypes";

/** The endpoint each provider type starts with. Changing the type swaps the endpoint ONLY while it is still one of
 * these - an endpoint the person typed (or picked from a preset) is never overwritten. */
const DEFAULT_ENDPOINTS: Record<string, string> = {
  openai_compatible: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  ollama: "http://localhost:11434/v1",
  lmstudio: "http://localhost:1234/v1",
};

interface Props {
  provider: AIProvider | null;
  onClose: () => void;
  onSaved: () => void;
}

export function ProviderForm({ provider, onClose, onSaved }: Props) {
  const [name, setName] = useState(provider?.name ?? "");
  const [providerType, setProviderType] = useState(provider?.providerType ?? "openai_compatible");
  const [apiBaseUrl, setApiBaseUrl] = useState(provider?.apiBaseUrl ?? "https://api.openai.com/v1");
  const [model, setModel] = useState(provider?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [temperature, setTemperature] = useState(provider?.temperature ?? 0.7);
  const [maxTokens, setMaxTokens] = useState(provider?.maxTokens ?? 1024);
  const [timeoutSeconds, setTimeoutSeconds] = useState(provider?.timeoutSeconds ?? 60);
  const [maxRequestsPerHour, setMaxRequestsPerHour] = useState(provider?.maxRequestsPerHour ?? undefined);
  const [maxRequestsPerDay, setMaxRequestsPerDay] = useState(provider?.maxRequestsPerDay ?? undefined);
  const [dailySpendingLimit, setDailySpendingLimit] = useState(
    provider?.dailySpendingLimitCents != null ? provider.dailySpendingLimitCents / 100 : undefined,
  );
  const [inputCostPer1k, setInputCostPer1k] = useState(provider?.inputCostPer1kCents ?? undefined);
  const [outputCostPer1k, setOutputCostPer1k] = useState(provider?.outputCostPer1kCents ?? undefined);
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const limitCents = dailySpendingLimit != null ? Math.round(dailySpendingLimit * 100) : null;

  // "Test connection" asks the core to test the SAVED provider, so it is only honest while nothing is unsaved.
  const dirty =
    provider != null &&
    (apiKey !== "" ||
      name !== provider.name ||
      providerType !== provider.providerType ||
      apiBaseUrl !== provider.apiBaseUrl ||
      model !== provider.model ||
      temperature !== provider.temperature ||
      maxTokens !== provider.maxTokens ||
      timeoutSeconds !== provider.timeoutSeconds ||
      enabled !== provider.enabled ||
      (maxRequestsPerHour ?? null) !== (provider.maxRequestsPerHour ?? null) ||
      (maxRequestsPerDay ?? null) !== (provider.maxRequestsPerDay ?? null) ||
      limitCents !== (provider.dailySpendingLimitCents ?? null) ||
      (inputCostPer1k ?? null) !== (provider.inputCostPer1kCents ?? null) ||
      (outputCostPer1k ?? null) !== (provider.outputCostPer1kCents ?? null));

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      // A blank limit is sent as an explicit null: the core reads a MISSING field as "leave it as it was", so
      // without this, emptying "Max requests / hour" would silently keep the old limit.
      const payload: Record<string, unknown> = {
        name, providerType, apiBaseUrl, model, temperature, maxTokens, timeoutSeconds,
        maxRequestsPerHour: maxRequestsPerHour ?? null,
        maxRequestsPerDay: maxRequestsPerDay ?? null,
        dailySpendingLimitCents: limitCents,
        inputCostPer1kCents: inputCostPer1k ?? null,
        outputCostPer1kCents: outputCostPer1k ?? null,
        enabled,
      };
      // Only send apiKey if the person actually typed one - an empty
      // field on an edit means "leave the existing key alone," not
      // "clear it." Explicitly clearing is a separate, deliberate action.
      if (apiKey) payload.apiKey = apiKey;

      if (provider) {
        await callCore("provider.update", { id: provider.id, ...payload });
      } else {
        await callCore("provider.create", payload);
      }
      onSaved();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    if (!provider) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await callCore<{ ok: boolean; sample?: string; error?: string }>("provider.testConnection", {
        id: provider.id,
      });
      setTestResult({ ok: result.ok, message: result.ok ? `Responded: "${result.sample}"` : result.error ?? "Failed" });
    } catch (err) {
      setTestResult({ ok: false, message: describeError(err) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-base/70 p-6">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-hairline bg-surface p-6">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-ink">{provider ? "Edit Provider" : "New Provider"}</h2>
          <button onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-md border border-danger/30 bg-elevated p-3 text-[12px] text-danger">{error}</div>
        )}

        <div className="space-y-4">
          {!provider && (
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                Quick start
              </label>
              <div className="flex flex-wrap gap-1.5">
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.hint}
                    onClick={() => {
                      setName(preset.label.replace(" (local)", ""));
                      setProviderType(preset.providerType);
                      setApiBaseUrl(preset.apiBaseUrl);
                      setModel(preset.model);
                      setApiKey("");
                    }}
                    className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                      apiBaseUrl === preset.apiBaseUrl
                        ? "border-accent bg-accent/10 text-accent"
                        : "border-hairline text-ink-muted hover:text-ink"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. My OpenAI account"
              className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Type</label>
            <select
              value={providerType}
              onChange={(e) => {
                const type = e.target.value as AIProvider["providerType"];
                setProviderType(type);
                if (Object.values(DEFAULT_ENDPOINTS).includes(apiBaseUrl) && DEFAULT_ENDPOINTS[type]) {
                  setApiBaseUrl(DEFAULT_ENDPOINTS[type]);
                }
              }}
              className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink"
            >
              <option value="openai_compatible">{PROVIDER_TYPE_LABELS.openai_compatible}</option>
              <option value="anthropic">{PROVIDER_TYPE_LABELS.anthropic}</option>
              <option value="ollama">{PROVIDER_TYPE_LABELS.ollama}</option>
              <option value="lmstudio">{PROVIDER_TYPE_LABELS.lmstudio}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Endpoint (base URL)</label>
            <input
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink font-mono"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">Model</label>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="e.g. gpt-4o, claude-sonnet-4-6, llama3, qwen2.5"
              className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-ink-muted">
              API Key {provider?.hasApiKey && <span className="text-ink-muted">(already set - leave blank to keep it)</span>}
            </label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                isLocalProviderType(providerType)
                  ? "not required for local servers"
                  : provider?.hasApiKey
                    ? "••••••••••••"
                    : "sk-…"
              }
              className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
            />
            <p className="mt-1 text-[10px] text-ink-muted">
              {isLocalProviderType(providerType)
                ? "Ollama and LM Studio run on this computer - leave the key blank, nothing needs one."
                : "Stored via your OS's secure credential storage where available, or an encrypted local file otherwise - never in plain text, and never sent anywhere except this provider's own endpoint."}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="mb-1 block text-[10px] text-ink-muted">Temperature</label>
              <input
                type="number" min={0} max={2} step={0.1} value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="w-full rounded border border-hairline bg-elevated px-2 py-1 text-[12px] text-ink"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-ink-muted">Max tokens</label>
              <input
                type="number" min={1} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="w-full rounded border border-hairline bg-elevated px-2 py-1 text-[12px] text-ink"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-ink-muted">Timeout (s)</label>
              <input
                type="number" min={1} value={timeoutSeconds} onChange={(e) => setTimeoutSeconds(Number(e.target.value))}
                className="w-full rounded border border-hairline bg-elevated px-2 py-1 text-[12px] text-ink"
              />
            </div>
          </div>

          <div className="rounded-md border border-hairline bg-elevated p-3">
            <p className="mb-2 text-[11px] font-medium text-ink-muted">
              Usage limits - Part 10's design goal is preventing accidental costs. Leave blank for no limit.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[10px] text-ink-muted">Max requests / hour</label>
                <input
                  type="number" min={0} value={maxRequestsPerHour ?? ""}
                  onChange={(e) => setMaxRequestsPerHour(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-ink-muted">Max requests / day</label>
                <input
                  type="number" min={0} value={maxRequestsPerDay ?? ""}
                  onChange={(e) => setMaxRequestsPerDay(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-ink-muted">Daily spending limit ($)</label>
                <input
                  type="number" min={0} step={0.01} value={dailySpendingLimit ?? ""}
                  onChange={(e) => setDailySpendingLimit(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              </div>
              <div />
              <div>
                <label className="mb-1 block text-[10px] text-ink-muted">Input cost (cents per 1K tokens)</label>
                <input
                  type="number" min={0} step={0.01} value={inputCostPer1k ?? ""}
                  onChange={(e) => setInputCostPer1k(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] text-ink-muted">Output cost (cents per 1K tokens)</label>
                <input
                  type="number" min={0} step={0.01} value={outputCostPer1k ?? ""}
                  onChange={(e) => setOutputCostPer1k(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-[12px] text-ink"
                />
              </div>
            </div>
            <p className="mt-2 text-[10px] text-ink-muted">
              Cost fields are optional - without them, Cost Dashboard shows token counts but not a dollar estimate,
              rather than guessing at pricing that could be out of date.
            </p>
          </div>

          <label className="flex items-center gap-2 text-[12px] text-ink">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Enabled
          </label>

          {provider && (
            <div>
              <button
                onClick={handleTest}
                disabled={testing || dirty}
                className="flex items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink disabled:opacity-50"
              >
                <FontAwesomeIcon icon={testing ? faSpinner : faPlugCirclePlus} spin={testing} className="text-[10px]" />
                {testing ? "Testing…" : "Test connection"}
              </button>
              {dirty && (
                <p className="mt-1.5 text-[10px] text-ink-muted">
                  Save your changes first - the test uses the saved settings, not what is in this form.
                </p>
              )}
              {testResult && (
                <p className={`mt-1.5 flex items-center gap-1.5 text-[11px] ${testResult.ok ? "text-success" : "text-danger"}`}>
                  <FontAwesomeIcon icon={testResult.ok ? faCircleCheck : faCircleXmark} className="text-[10px]" />
                  {testResult.message}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !name || !model || !apiBaseUrl}
            className="rounded-md bg-accent px-3.5 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
          >
            {saving ? "Saving…" : provider ? "Save Changes" : "Add Provider"}
          </button>
        </div>
      </div>
    </div>
  );
}
