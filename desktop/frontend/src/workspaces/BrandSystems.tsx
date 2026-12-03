import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPlus, faPalette, faDownload, faTrash, faMagnifyingGlass } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { EmptyState } from "../components/ui/EmptyState";
import { ProjectPicker } from "../components/ui/ProjectPicker";

interface BrandSystemSummary {
  id: string;
  name: string;
}

interface BrandSystemDetail {
  id: string;
  name: string;
  primaryFontId: string | null;
  secondaryFontId: string | null;
  accentFontId: string | null;
  colors: Record<string, string[]>;
  voice: { positioning?: string; mission?: string; tone?: string };
}

interface FontOption {
  id: string;
  fileName: string;
}

const COLOR_ROLES = ["primary", "secondary", "accent", "neutral"];

/** Typing and dragging only change the screen at once; the core is written this long after the last change. */
const SAVE_DELAY_MS = 400;

function FontRoleSelector({
  value,
  label,
  onChange,
}: {
  value: string | null;
  label: string;
  onChange: (fontId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<FontOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // null = not known yet; "missing" = the font is no longer in the library
  const [name, setName] = useState<string | "missing" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRequest = useRef(0);

  // The saved font is looked up by its ID. (Searching the text index for the id finds nothing, so every saved
  // role used to say "Loading…" for ever.)
  useEffect(() => {
    setName(null);
    if (!value) return;
    let alive = true;
    callCore<{ font: FontOption }>("font.get", { id: value })
      .then((r) => {
        if (alive) setName(r.font.fileName);
      })
      .catch(() => {
        if (alive) setName("missing");
      });
    return () => {
      alive = false;
    };
  }, [value]);

  // Only the NEWEST search may show its results, however late an older one answers.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const mine = ++searchRequest.current;
    setSearchError(null);
    if (!query.trim()) { setResults([]); setSearching(false); return; }
    setSearching(true);
    timer.current = setTimeout(async () => {
      try {
        const r = await callCore<{ fonts: FontOption[] }>("font.list", { query: query.trim(), limit: 50 });
        if (mine === searchRequest.current) setResults(r.fonts);
      } catch (err) {
        if (mine === searchRequest.current) {
          setResults([]);
          setSearchError(describeError(err));
        }
      } finally {
        if (mine === searchRequest.current) setSearching(false);
      }
    }, 250);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [query]);

  const shownName = !value ? "Not set" : name === "missing" ? "Font no longer in your library" : name ?? "Loading…";

  return (
    <div className="relative mb-2.5">
      <label className="mb-1 block text-[11px] font-medium text-ink-muted">{label}</label>
      <button
        onClick={() => setOpen((v) => !v)}
        className={`w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-left text-[12px] outline-none focus:border-accent ${name === "missing" ? "text-warning" : "text-ink"}`}
      >
        {shownName}
      </button>
      {open && (
        <div className="absolute left-0 top-full z-20 mt-1 w-full rounded-lg border border-hairline bg-surface shadow-xl">
          <div className="relative p-2">
            <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-4 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search fonts..."
              className="w-full rounded border border-hairline bg-base pl-7 px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
              autoFocus
            />
          </div>
          <div className="max-h-48 overflow-y-auto border-t border-hairline">
            <button
              onClick={() => { onChange(null); setOpen(false); setQuery(""); }}
              className="flex w-full items-center px-3 py-1.5 text-left text-[11px] text-ink-muted hover:bg-elevated"
            >
              Not set
            </button>
            {searching ? (
              <p className="px-3 py-3 text-center text-[11px] text-ink-muted">Searching…</p>
            ) : searchError ? (
              <p role="alert" className="px-3 py-3 text-center text-[11px] text-danger">{searchError}</p>
            ) : results.length > 0 ? (
              results.map((f) => (
                <button
                  key={f.id}
                  onClick={() => { onChange(f.id); setOpen(false); setQuery(""); setName(f.fileName); }}
                  className={`flex w-full items-center px-3 py-1.5 text-left text-[11px] ${f.id === value ? "bg-accent/10 text-accent" : "text-ink-muted hover:bg-elevated"}`}
                >
                  <span className="truncate">{f.fileName}</span>
                </button>
              ))
            ) : query.trim() ? (
              <p className="px-3 py-3 text-center text-[11px] text-ink-muted">No fonts found.</p>
            ) : (
              <p className="px-3 py-3 text-center text-[11px] text-ink-muted">Type to search fonts.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function BrandSystems() {
  const [systems, setSystems] = useState<BrandSystemSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BrandSystemDetail | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [tokenPreview, setTokenPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef<string | null>(null);
  const detailRef = useRef<BrandSystemDetail | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Edits made but not yet written. They belong to the brand system they were made in. */
  const pending = useRef<{ id: string; patch: Record<string, unknown> } | null>(null);

  function showDetail(next: BrandSystemDetail | null) {
    detailRef.current = next;
    setDetail(next);
  }

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ brandSystems: BrandSystemSummary[] }>("brandsystem.list");
      setSystems(result.brandSystems);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.brandSystems.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ brandSystems: BrandSystemSummary[] }>("brandsystem.list")
            .then((r) => {
              if (r.brandSystems.length > 0) setSystems(r.brandSystems);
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

  /** Reads a brand system. An answer for one you have already left is thrown away. */
  const loadDetail = useCallback(async (id: string) => {
    try {
      const result = await callCore<{ brandSystem: BrandSystemDetail }>("brandsystem.get", { id });
      if (activeRef.current !== id) return;
      showDetail(result.brandSystem);
      setTokenPreview(null);
    } catch (err) {
      if (activeRef.current === id) {
        showDetail(null);
        setError(describeError(err));
      }
    }
  }, []);

  /** Writes whatever is waiting. Safe to call at any time. */
  const flush = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    try {
      await callCore("brandsystem.update", { id: p.id, ...p.patch });
    } catch (err) {
      setError(describeError(err));
      if (activeRef.current === p.id) await loadDetail(p.id); // the screen goes back to what is really saved
    }
  }, [loadDetail]);

  // Leaving the screen must not lose the last edit.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  useEffect(() => {
    activeRef.current = activeId;
    showDetail(null); // never keep showing the previous brand system under the new one
    setError(null);
    if (activeId) void loadDetail(activeId);
  }, [activeId, loadDetail]);

  function selectSystem(id: string) {
    void flush();
    setActiveId(id);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const result = await callCore<{ brandSystem: BrandSystemSummary }>("brandsystem.create", {
        name: trimmed,
        projectId: projectId || undefined,
      });
      setName("");
      setShowForm(false);
      await refresh();
      selectSystem(result.brandSystem.id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDelete(s: BrandSystemSummary) {
    if (!window.confirm(`Delete the brand system "${s.name}"? Its colors, font roles and voice notes are deleted with it.`)) return;
    try {
      if (pending.current?.id === s.id) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        pending.current = null;
      }
      await callCore("brandsystem.delete", { id: s.id });
      if (activeId === s.id) setActiveId(null);
      await refresh();
    } catch (err) {
      setError(describeError(err));
    }
  }

  /** The screen changes at once; the core is written a moment after the last change, in one go. */
  function updateField(patch: Record<string, unknown>) {
    const current = detailRef.current;
    if (!activeId || !current) return;
    showDetail({ ...current, ...patch } as BrandSystemDetail);
    const p = pending.current?.id === activeId ? pending.current : { id: activeId, patch: {} };
    p.patch = { ...p.patch, ...patch };
    pending.current = p;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }

  function updateColor(role: string, index: number, hex: string) {
    const current = detailRef.current;
    if (!current) return;
    const colors = { ...current.colors };
    const list = [...(colors[role] ?? [])];
    list[index] = hex;
    colors[role] = list;
    updateField({ colors });
  }

  function addColor(role: string) {
    const current = detailRef.current;
    if (!current) return;
    const colors = { ...current.colors };
    colors[role] = [...(colors[role] ?? []), "#888888"];
    updateField({ colors });
  }

  function removeColor(role: string, index: number) {
    const current = detailRef.current;
    if (!current) return;
    const colors = { ...current.colors };
    colors[role] = (colors[role] ?? []).filter((_, i) => i !== index);
    updateField({ colors });
  }

  function updateVoice(field: "positioning" | "mission" | "tone", text: string) {
    const current = detailRef.current;
    if (!current) return;
    updateField({ voice: { ...current.voice, [field]: text } });
  }

  async function handleExport() {
    if (!activeId) return;
    try {
      await flush(); // export what is on screen, not what was saved a moment ago
      const result = await callCore<{ css: string }>("brandsystem.exportTokens", { id: activeId });
      setTokenPreview(result.css);
    } catch (err) {
      setError(describeError(err));
    }
  }

  return (
    <div className="flex h-full">
      <div className="flex w-56 shrink-0 flex-col border-r border-hairline">
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Brand Systems</h2>
          <div className="flex items-center gap-1.5">
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <button
              onClick={() => setShowForm((v) => !v)}
              aria-label="New brand system"
              className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[11px]" />
            </button>
          </div>
        </div>
        {showForm && (
          <form onSubmit={handleCreate} className="border-b border-hairline p-2.5">
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Brand name…"
              className="w-full rounded border border-hairline bg-base px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
            />
          </form>
        )}
        <div className="flex-1 overflow-y-auto">
          {systems.map((s) => (
            <div
              key={s.id}
              className={`group flex w-full items-center gap-2 px-3 py-2 ${
                s.id === activeId ? "bg-elevated" : "hover:bg-elevated/50"
              }`}
            >
              <button
                onClick={() => selectSystem(s.id)}
                className={`flex flex-1 items-center gap-2 truncate text-left text-[12px] ${
                  s.id === activeId ? "text-ink" : "text-ink-muted"
                }`}
              >
                <FontAwesomeIcon icon={faPalette} className="shrink-0 text-[11px]" />
                <span className="truncate">{s.name}</span>
              </button>
              <button
                onClick={() => void handleDelete(s)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                title="Delete brand system"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto px-6 py-6">
        {error && (
          <p role="alert" className="mx-auto mb-4 max-w-2xl rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {error}
          </p>
        )}
        {!detail ? (
          <EmptyState
            icon={faPalette}
            title="Brand Systems"
            description="Define typography roles, a color palette, and brand voice - then export as reusable design tokens."
          />
        ) : (
          <div className="mx-auto max-w-2xl">
            <div className="mb-5 flex items-center justify-between">
              <h1 className="text-lg font-semibold text-ink">{detail.name}</h1>
              <button
                onClick={handleExport}
                className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1.5 text-[12px] text-ink-muted hover:text-ink"
              >
                <FontAwesomeIcon icon={faDownload} className="text-[10px]" />
                Export tokens
              </button>
            </div>

            {tokenPreview && (
              <pre className="mb-5 overflow-x-auto rounded-md bg-elevated p-3 font-mono text-[11px] text-ink">
                {tokenPreview}
              </pre>
            )}

            <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 text-[13px] font-semibold text-ink">Typography</h2>
              {(
                [
                  ["primaryFontId", "Primary"],
                  ["secondaryFontId", "Secondary"],
                  ["accentFontId", "Accent"],
                ] as const
              ).map(([field, label]) => (
                <FontRoleSelector
                  key={field}
                  value={(detail as any)[field] as string | null}
                  label={label}
                  onChange={(fontId) => {
                    updateField({ [field]: fontId });
                  }}
                />
              ))}
            </section>

            <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 text-[13px] font-semibold text-ink">Colors</h2>
              {COLOR_ROLES.map((role) => (
                <div key={role} className="mb-3">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium capitalize text-ink-muted">{role}</span>
                    <button
                      onClick={() => addColor(role)}
                      className="text-[10px] text-ink-muted hover:text-accent"
                    >
                      + add
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {(detail.colors[role] ?? []).map((hex, i) => (
                      <div key={i} className="group relative">
                        <input
                          type="color"
                          value={hex}
                          aria-label={`${role} color ${i + 1}`}
                          onChange={(e) => updateColor(role, i, e.target.value)}
                          className="h-8 w-8 rounded border border-hairline bg-transparent"
                        />
                        <button
                          onClick={() => removeColor(role, i)}
                          aria-label={`Remove ${role} color ${i + 1}`}
                          className="absolute -right-1 -top-1 hidden h-3.5 w-3.5 items-center justify-center rounded-full bg-danger text-base group-hover:flex"
                        >
                          <FontAwesomeIcon icon={faTrash} className="text-[7px]" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </section>

            <section className="rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 text-[13px] font-semibold text-ink">Brand Voice</h2>
              {(["positioning", "mission", "tone"] as const).map((field) => (
                <div key={field} className="mb-2.5">
                  <label className="mb-1 block text-[11px] font-medium capitalize text-ink-muted">
                    {field}
                  </label>
                  <textarea
                    value={detail.voice[field] ?? ""}
                    onChange={(e) => updateVoice(field, e.target.value)}
                    rows={2}
                    className="w-full resize-none rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                  />
                </div>
              ))}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
