import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faStamp, faPlay, faTrash } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useOnActivate } from "../core/useOnActivate";
import { EmptyState } from "../components/ui/EmptyState";

interface TemplateSummary {
  id: string;
  name: string;
  templateType: string;
  data: { mode: string; fonts: unknown[] };
  createdAt: string;
}

/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function Templates({ active = true }: { active?: boolean }) {
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [applying, setApplying] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ templates: TemplateSummary[] }>("template.list");
      setTemplates(result.templates);
      setError(null);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.templates.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ templates: TemplateSummary[] }>("template.list")
            .then((r) => {
              if (r.templates.length > 0) setTemplates(r.templates);
            })
            .catch(() => undefined); // the first attempt already reported any real problem
        }, 1000);
      }
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unlisten = onCoreEvent("application.started", () => refresh());
    return () => {
      unlisten.then((f) => f());
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [refresh]);

  // A template saved from Comparison Studio must be here when you come back, not after a restart.
  useOnActivate(active, () => void refresh());

  async function handleApply(e: React.FormEvent) {
    e.preventDefault();
    if (!naming || !naming.name.trim()) return;
    const template = templates.find((t) => t.id === naming.id);
    if (!template) return;
    setApplying(template.id);
    setError(null);
    setMessage(null);
    try {
      const result = await callCore<{ comparisonId: string; skippedFonts: string[] }>("template.applyComparison", {
        templateId: template.id,
        name: naming.name.trim(),
      });
      setNaming(null);
      setMessage(
        result.skippedFonts.length > 0
          ? `Created - ${result.skippedFonts.length} font(s) from the original are no longer in your library and were skipped.`
          : "Created - open Comparison Studio to see it.",
      );
    } catch (err) {
      setError(describeError(err)); // the name form stays open, so it can be tried again
    } finally {
      setApplying(null);
    }
  }

  async function handleDelete(template: TemplateSummary) {
    if (!window.confirm(`Delete the template "${template.name}"? Comparisons already made from it are not affected.`)) return;
    setError(null);
    setMessage(null);
    try {
      await callCore("template.delete", { id: template.id });
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  const banner = error && (
    <div role="alert" className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
      {error}
    </div>
  );

  if (templates.length === 0) {
    return (
      <>
        {banner && <div className="mx-auto max-w-2xl px-8 pt-8">{banner}</div>}
        <EmptyState
          icon={faStamp}
          title="Templates"
          description='Save a Comparison Studio setup as a reusable template using "Save as template" - it will show up here to apply again later.'
        />
      </>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-ink">Templates</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Reusable Comparison Studio setups - mode, sample text, and fonts, saved as a snapshot.
        </p>
      </header>

      {banner}

      {message && (
        <div role="status" className="mb-4 rounded-md border border-accent/30 bg-elevated p-3 text-[12px] text-ink">
          {message}
        </div>
      )}

      <ul className="space-y-2.5">
        {templates.map((template) => (
          <li key={template.id} className="rounded-lg border border-hairline bg-surface p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">{template.name}</p>
                <p className="text-[11px] text-ink-muted">
                  {template.data.mode.replace(/_/g, " ")} · {template.data.fonts.length} font
                  {template.data.fonts.length === 1 ? "" : "s"}
                </p>
              </div>
              <div className="flex gap-1.5">
                <button
                  onClick={() => {
                    setMessage(null);
                    setNaming({ id: template.id, name: `${template.name} (copy)` });
                  }}
                  disabled={applying === template.id}
                  className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
                >
                  <FontAwesomeIcon icon={faPlay} className="text-[9px]" />
                  {applying === template.id ? "Applying…" : "Apply"}
                </button>
                <button
                  onClick={() => void handleDelete(template)}
                  aria-label="Delete template"
                  title="Delete template"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:text-danger"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[11px]" />
                </button>
              </div>
            </div>

            {naming?.id === template.id && (
              <form onSubmit={handleApply} className="mt-3 flex items-center gap-2 border-t border-hairline pt-3">
                <input
                  autoFocus
                  aria-label="Name for the new comparison"
                  value={naming.name}
                  onChange={(e) => setNaming({ id: template.id, name: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setNaming(null);
                  }}
                  className="min-w-0 flex-1 rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                />
                <button
                  type="submit"
                  disabled={!naming.name.trim() || applying === template.id}
                  className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
                >
                  Create
                </button>
                <button type="button" onClick={() => setNaming(null)} className="text-[12px] text-ink-muted hover:text-ink">
                  Cancel
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
