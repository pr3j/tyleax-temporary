import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPlus, faTrash, faBookOpen, faFont, faXmark } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useSelection } from "../core/SelectionContext";
import { journalEntryToObject } from "../core/objectModel";
import { EmptyState } from "../components/ui/EmptyState";
import { ProjectPicker } from "../components/ui/ProjectPicker";

interface JournalEntry {
  id: string;
  title: string;
  body: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FontOption {
  id: string;
  fileName: string;
}

interface EntryText {
  title: string;
  body: string;
}

type SaveState = "saved" | "saving" | "unsaved" | "failed";

/** Typing is saved this long after the last keystroke, in one go. */
const SAVE_DELAY_MS = 800;

const SAVE_LABELS: Record<SaveState, string> = {
  saved: "Saved",
  saving: "Saving…",
  unsaved: "Not saved yet",
  failed: "Not saved - will retry",
};

export function Journal() {
  const { select } = useSelection();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [linkedFonts, setLinkedFonts] = useState<FontOption[]>([]);
  const [showFontPicker, setShowFontPicker] = useState(false);
  const [fontQuery, setFontQuery] = useState("");
  const [fontResults, setFontResults] = useState<FontOption[]>([]);
  const [fontSearching, setFontSearching] = useState(false);
  const [projectId, setProjectId] = useState("");

  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef<string | null>(null);
  const entriesRef = useRef<JournalEntry[]>([]);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const fontRequest = useRef(0);
  /** What is in the editor right now (state lags a render behind). */
  const latestText = useRef<EntryText>({ title: "", body: "" });
  /** What the core is known to hold for each entry, so "has it changed?" never depends on a possibly stale list. */
  const saved = useRef(new Map<string, EntryText>());
  /** Text typed but not yet saved, per entry - it must survive switching to another entry and back. */
  const unsaved = useRef(new Map<string, EntryText>());

  function setEntriesBoth(next: JournalEntry[]) {
    entriesRef.current = next;
    setEntries(next);
  }

  /** The list as the core has it, with whatever you have typed but not yet saved laid over it. */
  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ entries: JournalEntry[] }>("journal.list");
      for (const e of result.entries) if (!unsaved.current.has(e.id)) saved.current.set(e.id, { title: e.title, body: e.body });
      setEntriesBoth(
        result.entries.map((e) => {
          const pending = unsaved.current.get(e.id);
          return pending ? { ...e, ...pending } : e;
        }),
      );
      setError(null);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.entries.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ entries: JournalEntry[] }>("journal.list")
            .then((r) => {
              if (r.entries.length > 0) setEntriesBoth(r.entries);
            })
            .catch(() => undefined); // the first attempt already reported any real problem
        }, 1000);
      }
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  /** Writes one entry's pending text. Writes go strictly one after another. */
  const flushEntry = useCallback(
    (id: string) => {
      const pending = unsaved.current.get(id);
      if (!pending) return Promise.resolve();
      if (activeRef.current === id) setSaveState("saving");
      saveChain.current = saveChain.current.then(async () => {
        try {
          await callCore("journal.update", { id, title: pending.title, body: pending.body });
          saved.current.set(id, pending);
          const now = unsaved.current.get(id);
          if (now && now.title === pending.title && now.body === pending.body) unsaved.current.delete(id);
          // You may have typed on (or typed back to the old text) while this write was in flight: then what the core
          // now holds is NOT what the editor shows, and the editor's text must be written too.
          if (activeRef.current === id) {
            const shown = latestText.current;
            if (shown.title !== pending.title || shown.body !== pending.body) {
              unsaved.current.set(id, { ...shown });
              if (saveTimer.current) clearTimeout(saveTimer.current);
              saveTimer.current = setTimeout(() => flushAll(), SAVE_DELAY_MS);
            }
            setSaveState(unsaved.current.has(id) ? "unsaved" : "saved");
          }
          if (unsaved.current.size === 0) void refresh(); // timestamps and snippets, once nothing newer is waiting
        } catch (err) {
          setError(describeError(err));
          if (activeRef.current === id) setSaveState("failed");
        }
      });
      return saveChain.current;
    },
    [refresh],
  );

  function flushAll() {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    for (const id of Array.from(unsaved.current.keys())) void flushEntry(id);
  }

  useEffect(() => {
    void refresh();
    const unlisten1 = onCoreEvent("journal.created", () => refresh());
    const unlisten2 = onCoreEvent("application.started", () => refresh());
    return () => {
      unlisten1.then((f) => f());
      unlisten2.then((f) => f());
      if (retryTimer.current) clearTimeout(retryTimer.current);
      flushAll(); // leaving the screen must not lose the last words
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const refreshLinkedFonts = useCallback(async (entryId: string) => {
    try {
      const result = await callCore<{ fonts: FontOption[] }>("journal.listFontsForEntry", { entryId });
      if (activeRef.current === entryId) setLinkedFonts(result.fonts);
    } catch (err) {
      if (activeRef.current === entryId) setError(describeError(err));
    }
  }, []);

  const active = entries.find((e) => e.id === activeId) ?? null;

  // Load the selected entry into the editor when the selection changes - with any text you had typed and not yet saved.
  useEffect(() => {
    activeRef.current = activeId;
    setLinkedFonts([]); // never show the previous entry's fonts under this one
    setShowFontPicker(false);
    setFontQuery("");
    const entry = entriesRef.current.find((e) => e.id === activeId);
    if (!entry) return;
    const text = { title: entry.title, body: entry.body }; // the list always carries text not yet saved (see edit / refresh)
    latestText.current = text;
    setTitle(text.title);
    setBody(text.body);
    setSaveState(unsaved.current.has(entry.id) ? "unsaved" : "saved");
    select(journalEntryToObject({ ...entry, ...text }));
    void refreshLinkedFonts(entry.id);
    // Only react to switching entries, not to every entries[] refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  /** The editor shows the change at once; it is saved a moment after the last keystroke. */
  function edit(nextTitle: string, nextBody: string) {
    setTitle(nextTitle);
    setBody(nextBody);
    latestText.current = { title: nextTitle, body: nextBody };
    const id = activeRef.current;
    if (!id) return;
    const known = saved.current.get(id);
    if (known && known.title === nextTitle && known.body === nextBody) {
      unsaved.current.delete(id); // back to exactly what is saved
      setSaveState("saved");
    } else {
      unsaved.current.set(id, { title: nextTitle, body: nextBody });
      setSaveState("unsaved");
    }
    setEntriesBoth(entriesRef.current.map((e) => (e.id === id ? { ...e, title: nextTitle, body: nextBody } : e)));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => flushAll(), SAVE_DELAY_MS);
  }

  function openEntry(id: string) {
    if (id === activeRef.current) return;
    flushAll(); // the entry you are leaving is written NOW, to itself, before the editor shows another
    setActiveId(id);
  }

  async function handleCreate() {
    try {
      flushAll();
      const created = await callCore<{ entry: JournalEntry }>("journal.create", {
        title: "Untitled entry",
        body: "",
        projectId: projectId || undefined,
      });
      await refresh();
      setActiveId(created.entry.id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDelete(entry: JournalEntry) {
    if (!window.confirm(`Delete the entry "${entry.title}"? This cannot be undone.`)) return;
    try {
      unsaved.current.delete(entry.id); // never "save" into an entry that is being deleted
      saved.current.delete(entry.id);
      if (activeId === entry.id) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        setActiveId(null);
      }
      await callCore("journal.delete", { id: entry.id });
      await refresh();
    } catch (err) {
      await refresh(); // put the list back as the core has it…
      setError(describeError(err)); // …and only then say what went wrong (a good refresh clears the message)
    }
  }

  // Font search for linking: only the NEWEST search may show its results, however late an older one answers.
  useEffect(() => {
    const mine = ++fontRequest.current;
    if (!showFontPicker || !fontQuery.trim()) {
      setFontResults([]);
      setFontSearching(false);
      return;
    }
    setFontSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await callCore<{ fonts: FontOption[] }>("font.list", { query: fontQuery.trim(), limit: 50 });
        if (mine === fontRequest.current) setFontResults(r.fonts);
      } catch (err) {
        if (mine === fontRequest.current) {
          setFontResults([]);
          setError(describeError(err));
        }
      } finally {
        if (mine === fontRequest.current) setFontSearching(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [fontQuery, showFontPicker]);

  async function handleLinkFont(fontId: string) {
    if (!activeId) return;
    try {
      await callCore("journal.linkFont", { entryId: activeId, fontId });
      setShowFontPicker(false);
      setFontQuery("");
      await refreshLinkedFonts(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleUnlinkFont(fontId: string) {
    if (!activeId) return;
    try {
      await callCore("journal.unlinkFont", { entryId: activeId, fontId });
      await refreshLinkedFonts(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  return (
    <div className="flex h-full">
      {/* Entry list */}
      <div className="flex w-72 shrink-0 flex-col border-r border-hairline">
        <div className="flex items-center justify-between border-b border-hairline px-3.5 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Entries</h2>
          <div className="flex items-center gap-1.5">
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <button
              onClick={handleCreate}
              className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink"
              title="New entry"
              aria-label="New entry"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[11px]" />
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="px-3.5 py-2 text-[11px] text-danger">
            {error}
          </p>
        )}

        <div className="flex-1 overflow-y-auto">
          {entries.length === 0 ? (
            <p className="px-3.5 py-6 text-center text-[12px] text-ink-muted">
              No entries yet. Start with whatever you noticed today.
            </p>
          ) : (
            entries.map((entry) => (
              <button
                key={entry.id}
                onClick={() => openEntry(entry.id)}
                className={`group flex w-full flex-col gap-0.5 border-b border-hairline px-3.5 py-2.5 text-left transition-colors ${
                  entry.id === activeId ? "bg-elevated" : "hover:bg-elevated/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[12px] font-medium text-ink">{entry.title}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Delete entry"
                    title="Delete entry"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(entry);
                    }}
                    className="shrink-0 rounded p-1 text-ink-muted/0 hover:text-danger group-hover:text-ink-muted"
                  >
                    <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                  </span>
                </div>
                <span className="truncate text-[11px] text-ink-muted">
                  {entry.body || "Empty"}
                </span>
                <span className="font-mono text-[10px] text-ink-muted/70">
                  {new Date(entry.updatedAt).toLocaleString()}
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Editor */}
      <div className="min-w-0 flex-1">
        {!active ? (
          <EmptyState
            icon={faBookOpen}
            title="Typography Journal"
            description="Select an entry, or start a new one, to write about what you noticed today."
          />
        ) : (
          <div className="flex h-full flex-col px-8 py-6">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <input
                value={title}
                onChange={(e) => edit(e.target.value, body)}
                placeholder="Entry title"
                className="min-w-0 flex-1 bg-transparent text-lg font-semibold text-ink outline-none placeholder:text-ink-muted"
              />
              <span role="status" className={`shrink-0 text-[10px] ${saveState === "failed" ? "text-danger" : "text-ink-muted"}`}>
                {SAVE_LABELS[saveState]}
              </span>
            </div>
            <textarea
              value={body}
              onChange={(e) => edit(title, e.target.value)}
              placeholder="Write freely - this saves automatically."
              className="min-h-0 flex-1 resize-none bg-transparent text-[13px] leading-relaxed text-ink outline-none placeholder:text-ink-muted"
            />

            <div className="mt-3 border-t border-hairline pt-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                  Linked fonts
                </span>
                <button
                  onClick={() => setShowFontPicker((v) => !v)}
                  className="flex items-center gap-1 text-[10px] text-ink-muted hover:text-accent"
                >
                  <FontAwesomeIcon icon={faPlus} className="text-[8px]" />
                  Link a font
                </button>
              </div>

              {showFontPicker && (
                <div className="mb-2 rounded-md bg-elevated p-2">
                  <input
                    autoFocus
                    value={fontQuery}
                    onChange={(e) => setFontQuery(e.target.value)}
                    placeholder="Search fonts…"
                    className="mb-2 w-full rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {fontSearching ? (
                      <span className="text-[10px] text-ink-muted">Searching…</span>
                    ) : fontQuery.trim() && fontResults.filter((f) => !linkedFonts.some((x) => x.id === f.id)).length === 0 ? (
                      <span className="text-[10px] text-ink-muted">No fonts found.</span>
                    ) : !fontQuery.trim() ? (
                      <span className="text-[10px] text-ink-muted">Type to search your fonts.</span>
                    ) : (
                      fontResults
                        .filter((f) => !linkedFonts.some((existing) => existing.id === f.id))
                        .map((f) => (
                          <button
                            key={f.id}
                            onClick={() => handleLinkFont(f.id)}
                            className="rounded-full border border-hairline px-2 py-0.5 text-[10px] text-ink hover:border-accent"
                          >
                            {f.fileName}
                          </button>
                        ))
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-1.5">
                {linkedFonts.length === 0 && (
                  <span className="text-[11px] text-ink-muted">None linked yet.</span>
                )}
                {linkedFonts.map((font) => (
                  <span
                    key={font.id}
                    className="flex items-center gap-1.5 rounded-full bg-elevated py-1 pl-2 pr-1 text-[11px] text-ink"
                  >
                    <FontAwesomeIcon icon={faFont} className="text-[9px] text-ink-muted" />
                    {font.fileName}
                    <button
                      onClick={() => handleUnlinkFont(font.id)}
                      aria-label={`Unlink ${font.fileName}`}
                      className="flex h-3.5 w-3.5 items-center justify-center rounded-full text-ink-muted hover:text-danger"
                    >
                      <FontAwesomeIcon icon={faXmark} className="text-[8px]" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
