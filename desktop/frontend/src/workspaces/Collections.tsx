import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPlus, faLayerGroup, faTrash, faFont, faMagnifyingGlass } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useOnActivate } from "../core/useOnActivate";
import { EmptyState } from "../components/ui/EmptyState";

interface CollectionSummary {
  id: string;
  name: string;
  description: string | null;
}

interface FontInCollection {
  id: string;
  file_name: string;
  style_name: string | null;
}

interface FontOption {
  id: string;
  fileName: string;
}

/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function Collections({ active = true }: { active?: boolean }) {
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [fonts, setFonts] = useState<FontInCollection[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [showFontPicker, setShowFontPicker] = useState(false);
  const [fontQuery, setFontQuery] = useState("");
  const [fontSearchResults, setFontSearchResults] = useState<FontOption[]>([]);
  const [fontSearching, setFontSearching] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fontSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRequest = useRef(0);
  const activeRef = useRef<string | null>(null);

  const refreshCollections = useCallback(async () => {
    try {
      const result = await callCore<{ collections: CollectionSummary[] }>("collection.list");
      setCollections(result.collections);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.collections.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ collections: CollectionSummary[] }>("collection.list")
            .then((r) => {
              if (r.collections.length > 0) setCollections(r.collections);
            })
            .catch(() => undefined); // the first attempt already reported any real problem
        }, 1000);
      }
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refreshCollections();
    const unlisten = onCoreEvent("application.started", () => refreshCollections());
    return () => {
      unlisten.then((f) => f());
      if (retryTimer.current) clearTimeout(retryTimer.current);
    };
  }, [refreshCollections]);

  // Font search: only the NEWEST search may show its results, however late an older one answers.
  useEffect(() => {
    if (fontSearchTimer.current) clearTimeout(fontSearchTimer.current);
    const mine = ++searchRequest.current;
    if (!fontQuery.trim()) { setFontSearchResults([]); setFontSearching(false); return; }
    setFontSearching(true);
    fontSearchTimer.current = setTimeout(async () => {
      try {
        const r = await callCore<{ fonts: FontOption[] }>("font.list", { query: fontQuery.trim(), limit: 50 });
        if (mine === searchRequest.current) setFontSearchResults(r.fonts);
      } catch (err) {
        if (mine === searchRequest.current) {
          setFontSearchResults([]);
          setError(describeError(err));
        }
      } finally {
        if (mine === searchRequest.current) setFontSearching(false);
      }
    }, 250);
    return () => { if (fontSearchTimer.current) clearTimeout(fontSearchTimer.current); };
  }, [fontQuery]);

  /** Reads a collection's fonts. An answer for a collection you have already left is thrown away. */
  const refreshFonts = useCallback(async (collectionId: string) => {
    try {
      const result = await callCore<{ fonts: FontInCollection[] }>("collection.listFonts", { collectionId });
      if (activeRef.current === collectionId) setFonts(result.fonts);
    } catch (err) {
      if (activeRef.current === collectionId) {
        setFonts([]);
        setError(describeError(err));
      }
    }
  }, []);

  useEffect(() => {
    activeRef.current = activeId;
    setFonts([]); // never keep showing the previous collection's fonts under the new name
    setError(null);
    if (activeId) void refreshFonts(activeId);
  }, [activeId, refreshFonts]);

  // Something made on another screen (the basket, say) must be here when you come back, not after a restart.
  useOnActivate(active, () => {
    void refreshCollections();
    if (activeRef.current) void refreshFonts(activeRef.current);
  });

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const result = await callCore<{ collection: CollectionSummary }>("collection.create", { name: trimmed });
      setName("");
      setShowForm(false);
      await refreshCollections();
      setActiveId(result.collection.id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDeleteCollection(c: CollectionSummary) {
    if (!window.confirm(`Delete the collection "${c.name}"? The fonts themselves stay in your library.`)) return;
    try {
      await callCore("collection.delete", { id: c.id });
      if (activeId === c.id) {
        setActiveId(null);
        setFonts([]);
      }
      await refreshCollections();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleAddFont(fontId: string) {
    if (!activeId) return;
    try {
      await callCore("collection.addFont", { collectionId: activeId, fontId });
      setShowFontPicker(false);
      setFontQuery("");
      await refreshFonts(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleRemoveFont(fontId: string) {
    if (!activeId) return;
    try {
      await callCore("collection.removeFont", { collectionId: activeId, fontId });
      await refreshFonts(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  const activeCollection = collections.find((c) => c.id === activeId);

  return (
    <div className="flex h-full">
      <div className="flex w-56 shrink-0 flex-col border-r border-hairline">
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Collections</h2>
          <button
            onClick={() => setShowForm((v) => !v)}
            aria-label="New collection"
            className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[11px]" />
          </button>
        </div>

        {showForm && (
          <form onSubmit={handleCreate} className="border-b border-hairline p-2.5">
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Collection name…"
              className="w-full rounded border border-hairline bg-base px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
            />
          </form>
        )}

        <div className="flex-1 overflow-y-auto">
          {collections.map((c) => (
            <div
              key={c.id}
              className={`group flex w-full items-center gap-2 px-3 py-2 ${
                c.id === activeId ? "bg-elevated" : "hover:bg-elevated/50"
              }`}
            >
              <button
                onClick={() => setActiveId(c.id)}
                className={`flex flex-1 items-center gap-2 truncate text-left text-[12px] ${
                  c.id === activeId ? "text-ink" : "text-ink-muted"
                }`}
              >
                <FontAwesomeIcon icon={faLayerGroup} className="shrink-0 text-[11px]" />
                <span className="truncate">{c.name}</span>
              </button>
              <button
                onClick={() => void handleDeleteCollection(c)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                title="Delete collection"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="min-w-0 flex-1 px-6 py-6">
        {error && (
          <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {error}
          </p>
        )}
        {!activeCollection ? (
          <EmptyState
            icon={faLayerGroup}
            title="Collections"
            description="Curate hand-picked groups of fonts across libraries and families - select one from the list, or create a new one."
          />
        ) : (
          <>
            <div className="mb-4 flex items-center justify-between">
              <h1 className="text-lg font-semibold text-ink">{activeCollection.name}</h1>
              <button
                onClick={() => { setShowFontPicker((v) => !v); setFontQuery(""); }}
                className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[12px] font-medium text-base"
              >
                <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
                Add font
              </button>
            </div>

            {showFontPicker && (
              <div className="mb-4 rounded-md border border-hairline bg-surface p-3">
                <div className="relative mb-2">
                  <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted" />
                  <input
                    value={fontQuery}
                    onChange={(e) => setFontQuery(e.target.value)}
                    placeholder="Search fonts..."
                    className="w-full rounded border border-hairline bg-base px-2 pl-7 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                    autoFocus
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fontSearching ? (
                    <p className="w-full py-2 text-center text-[11px] text-ink-muted">Searching…</p>
                  ) : (
                    fontSearchResults
                      .filter((f) => !fonts.some((existing) => existing.id === f.id))
                      .map((f) => (
                        <button
                          key={f.id}
                          onClick={() => handleAddFont(f.id)}
                          className="rounded-full border border-hairline px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                        >
                          {f.fileName}
                        </button>
                      ))
                  )}
                  {fontQuery.trim() && fontSearchResults.length === 0 && !fontSearching && (
                    <p className="w-full py-2 text-center text-[11px] text-ink-muted">No fonts found.</p>
                  )}
                  {!fontQuery.trim() && (
                    <p className="w-full py-2 text-center text-[11px] text-ink-muted">Type to search fonts.</p>
                  )}
                </div>
              </div>
            )}

            {fonts.length === 0 ? (
              <p className="py-8 text-center text-[12px] text-ink-muted">
                No fonts in this collection yet.
              </p>
            ) : (
              <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                {fonts.map((font) => (
                  <li
                    key={font.id}
                    className="group relative flex items-center gap-2 rounded-lg border border-hairline bg-surface p-3"
                  >
                    <FontAwesomeIcon icon={faFont} className="shrink-0 text-ink-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-medium text-ink">{font.file_name}</p>
                      <p className="truncate text-[10px] text-ink-muted">{font.style_name || "Regular"}</p>
                    </div>
                    <button
                      onClick={() => handleRemoveFont(font.id)}
                      aria-label="Remove from collection"
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                    >
                      <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
