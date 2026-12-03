import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faBookOpen, faPaperPlane, faPen, faPlus, faTrash, faXmark } from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { EmptyState } from "../ui/EmptyState";
import type { AIPrompt, AIProvider } from "../../core/aiTypes";

function PromptEditor({ prompt, onClose, onSaved }: { prompt: AIPrompt | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(prompt?.name ?? "");
  const [category, setCategory] = useState(prompt?.category ?? "");
  const [promptText, setPromptText] = useState(prompt?.promptText ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      if (prompt) {
        await callCore("prompt.update", { id: prompt.id, name, category: category || null, promptText });
      } else {
        await callCore("prompt.create", { name, category: category || null, promptText });
      }
      onSaved();
    } catch (err) {
      setError(describeError(err)); // the editor stays open, with everything you typed
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-base/70 p-6">
      <div className="w-full max-w-lg rounded-lg border border-hairline bg-surface p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-ink">{prompt ? "Edit Prompt" : "New Prompt"}</h2>
          <button onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>
        {error && (
          <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {error}
          </p>
        )}
        <div className="space-y-3">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
            className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
          />
          <input
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="Category (optional)"
            className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
          />
          <textarea
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            placeholder="Prompt text - use {{variableName}} for anything that should change each time"
            rows={6}
            className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink placeholder:text-ink-muted"
          />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted">
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving || !name || !promptText}
            className="rounded-md bg-accent px-3.5 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function UsePromptDialog({ prompt, providers, onClose }: { prompt: AIPrompt; providers: AIProvider[]; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [providerId, setProviderId] = useState(providers.find((p) => p.enabled)?.id ?? "");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSend() {
    setSending(true);
    setError(null);
    let createdConversation = false;
    try {
      const { rendered } = await callCore<{ rendered: string }>("prompt.render", { id: prompt.id, variables: values });
      const conversation = await callCore<{ id: string }>("conversation.create", { title: prompt.name, providerId });
      createdConversation = true;
      await callCore("conversation.sendMessage", { id: conversation.id, content: rendered });
      setResult(`Started in Conversations as "${prompt.name}".`);
    } catch (err) {
      setError(
        createdConversation
          ? `The message could not be sent: ${describeError(err)} The conversation was created, though - you can find it in Conversations.`
          : describeError(err),
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-base/70 p-6">
      <div className="w-full max-w-md rounded-lg border border-hairline bg-surface p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-ink">{prompt.name}</h2>
          <button onClick={onClose} aria-label="Close" className="text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>

        {error && (
          <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {error}
          </p>
        )}
        {result ? (
          <p className="text-[13px] text-success">{result}</p>
        ) : (
          <div className="space-y-3">
            {providers.length === 0 ? (
              <p className="text-[12px] text-ink-muted">Add a provider first, in the Providers tab.</p>
            ) : (
              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                className="w-full rounded-md border border-hairline bg-elevated px-2.5 py-1.5 text-[13px] text-ink"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            )}
            {prompt.variables.map((variable) => (
              <div key={variable}>
                <label className="mb-1 block text-[11px] text-ink-muted">{variable}</label>
                <input
                  value={values[variable] ?? ""}
                  onChange={(e) => setValues({ ...values, [variable]: e.target.value })}
                  className="w-full rounded-md border border-hairline bg-elevated px-3 py-2 text-[13px] text-ink"
                />
              </div>
            ))}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-hairline px-3 py-1.5 text-[12px] text-ink-muted">
            {result ? "Close" : "Cancel"}
          </button>
          {!result && (
            <button
              onClick={handleSend}
              disabled={sending || !providerId}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
            >
              <FontAwesomeIcon icon={faPaperPlane} className="text-[10px]" /> {sending ? "Sending…" : "Send"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function PromptsPanel() {
  const [prompts, setPrompts] = useState<AIPrompt[]>([]);
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<AIPrompt | null>(null);
  const [using, setUsing] = useState<AIPrompt | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [promptResult, providerResult] = await Promise.all([
        callCore<{ prompts: AIPrompt[] }>("prompt.list"),
        callCore<{ providers: AIProvider[] }>("provider.list"),
      ]);
      setPrompts(promptResult.prompts);
      setProviders(providerResult.providers);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleDelete(prompt: AIPrompt) {
    if (!confirm(`Delete "${prompt.name}"?`)) return;
    try {
      await callCore("prompt.delete", { id: prompt.id });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  function openNew() {
    setEditing(null);
    setEditorOpen(true);
  }

  const banner = error && (
    <p role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      {error}
    </p>
  );
  const editor = editorOpen && (
    <PromptEditor
      prompt={editing}
      onClose={() => setEditorOpen(false)}
      onSaved={() => {
        setEditorOpen(false);
        void refresh();
      }}
    />
  );

  if (prompts.length === 0) {
    // Still offers "New Prompt": with no button here, deleting the last prompt would leave no way to make another.
    return (
      <>
        {banner && <div className="mx-auto max-w-2xl px-8 pt-8">{banner}</div>}
        <EmptyState
          icon={faBookOpen}
          title="No prompts yet"
          description="Save reusable prompts, with {{variables}} for anything that changes each time."
          action={
            <button onClick={openNew} className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base">
              <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> New Prompt
            </button>
          }
        />
        {editor}
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink">Prompt Library</h1>
          <p className="mt-1 text-[13px] text-ink-muted">Reusable prompts, including a few built-in starting points.</p>
        </div>
        <button
          onClick={openNew}
          className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[9px]" /> New Prompt
        </button>
      </header>

      {banner}

      <ul className="space-y-2">
        {prompts.map((prompt) => (
          <li key={prompt.id} className="rounded-lg border border-hairline bg-surface p-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">
                  {prompt.name}
                  {prompt.category && <span className="ml-1.5 rounded bg-elevated px-1.5 py-0.5 text-[10px] text-ink-muted">{prompt.category}</span>}
                </p>
                <p className="mt-1 line-clamp-2 text-[12px] text-ink-muted">{prompt.promptText}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button onClick={() => setUsing(prompt)} className="rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink hover:border-accent/40">
                  Use
                </button>
                <button
                  onClick={() => {
                    setEditing(prompt);
                    setEditorOpen(true);
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                  aria-label="Edit"
                >
                  <FontAwesomeIcon icon={faPen} className="text-[10px]" />
                </button>
                <button
                  onClick={() => handleDelete(prompt)}
                  className="flex h-7 w-7 items-center justify-center rounded-md text-ink-muted hover:text-danger"
                  aria-label="Delete"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      {editor}
      {using && <UsePromptDialog prompt={using} providers={providers} onClose={() => setUsing(null)} />}
    </div>
  );
}
