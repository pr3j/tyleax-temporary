import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faPlus,
  faTrash,
  faTableColumns,
  faLayerGroup,
  faTableCells,
  faBookmark,
  faMagnifyingGlass,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useOnActivate } from "../core/useOnActivate";
import { useFontFace } from "../core/useFontFace";
import { EmptyState } from "../components/ui/EmptyState";
import { ProjectPicker } from "../components/ui/ProjectPicker";

interface ComparisonSummary {
  id: string;
  name: string;
  mode: "side_by_side" | "overlay" | "multi";
}

interface ComparisonCard {
  cardId: string;
  fontId: string;
  position: number;
  overrides: { fontSize?: number; color?: string };
  fileName: string;
  styleName: string | null;
}

interface ComparisonDetail {
  comparison: ComparisonSummary & { sampleText: string; settings: { fontSize?: number; color?: string } };
  fonts: ComparisonCard[];
}

interface FontOption {
  id: string;
  fileName: string;
}

const MODES: { id: ComparisonSummary["mode"]; label: string; icon: typeof faTableColumns }[] = [
  { id: "side_by_side", label: "Side by side", icon: faTableColumns },
  { id: "overlay", label: "Overlay", icon: faLayerGroup },
  { id: "multi", label: "Multi", icon: faTableCells },
];

function Card({
  card,
  sampleText,
  globalSize,
  globalColor,
  onRemove,
  onOverride,
}: {
  card: ComparisonCard;
  sampleText: string;
  globalSize: number;
  globalColor: string;
  onRemove: () => void;
  onOverride: (overrides: ComparisonCard["overrides"]) => void;
}) {
  const { fontFamily, loading, failed } = useFontFace(card.fontId);
  const size = card.overrides.fontSize ?? globalSize;
  const color = card.overrides.color ?? globalColor;
  const hasOverride = card.overrides.fontSize != null || card.overrides.color != null;

  return (
    <div className="group relative rounded-lg border border-hairline bg-surface p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-medium text-ink">{card.fileName}</p>
          <p className="truncate text-[10px] text-ink-muted">{card.styleName || "Regular"}</p>
        </div>
        <button
          onClick={onRemove}
          aria-label="Remove from comparison"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
        >
          <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
        </button>
      </div>

      <div className="mb-3 flex min-h-24 items-center overflow-x-auto rounded bg-base px-3 py-4">
        {loading ? (
          <span className="text-[11px] text-ink-muted">Loading font…</span>
        ) : failed ? (
          <span role="status" className="text-[11px] text-warning">
            This font could not be loaded, so it cannot be previewed here.
          </span>
        ) : (
          <span
            style={{
              fontFamily: fontFamily ?? undefined,
              fontSize: `${size}px`,
              color,
              whiteSpace: "nowrap",
            }}
          >
            {sampleText}
          </span>
        )}
      </div>

      <label className="flex items-center gap-1.5 text-[10px] text-ink-muted">
        <input
          type="checkbox"
          checked={hasOverride}
          onChange={(e) =>
            onOverride(e.target.checked ? { fontSize: globalSize, color: globalColor } : {})
          }
        />
        Override this card
      </label>
      {hasOverride && (
        <div className="mt-1.5 flex items-center gap-2">
          <input
            type="range"
            min={12}
            max={140}
            value={size}
            onChange={(e) => onOverride({ ...card.overrides, fontSize: Number(e.target.value) })}
            className="flex-1"
          />
          <input
            type="color"
            value={color}
            onChange={(e) => onOverride({ ...card.overrides, color: e.target.value })}
            className="h-5 w-7 rounded border border-hairline bg-transparent"
          />
        </div>
      )}
    </div>
  );
}

/** Typing and dragging sliders only update the screen at once; the core is written ~0.4 s after the
 * last change, in one go (it used to be written on every keystroke and every slider tick). */
const SAVE_DELAY_MS = 400;

interface PendingEdits {
  /** The comparison these edits were made in - they must never land in another one. */
  id: string;
  sampleText?: string;
  settings?: { fontSize: number; color: string };
  overrides: Record<string, ComparisonCard["overrides"]>;
}

/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function Comparison({ active = true }: { active?: boolean }) {
  const [comparisons, setComparisons] = useState<ComparisonSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ComparisonDetail | null>(null);
  const [opening, setOpening] = useState(false);
  const [showFontPicker, setShowFontPicker] = useState(false);
  const [fontQuery, setFontQuery] = useState("");
  const [fontSearchResults, setFontSearchResults] = useState<FontOption[]>([]);
  const [fontSearching, setFontSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [globalSize, setGlobalSize] = useState(48);
  const [globalColor, setGlobalColor] = useState("#e8e6e3");
  const [projectId, setProjectId] = useState("");
  const [templateName, setTemplateName] = useState<string | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fontSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRequest = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<PendingEdits | null>(null);
  const activeRef = useRef<string | null>(null);
  const globals = useRef({ size: 48, color: "#e8e6e3" });

  function flashNotice(text: string) {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 6000);
  }

  /** Writes whatever is waiting to be saved. Safe to call at any time (and from several places). */
  const flush = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    try {
      if (p.sampleText !== undefined || p.settings) {
        await callCore("comparison.update", {
          id: p.id,
          ...(p.sampleText !== undefined ? { sampleText: p.sampleText } : {}),
          ...(p.settings ? { settings: p.settings } : {}),
        });
      }
      for (const [cardId, overrides] of Object.entries(p.overrides)) {
        await callCore("comparison.setOverrides", { cardId, overrides });
      }
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  function queueEdit(
    id: string,
    edit: { sampleText?: string; settings?: { fontSize: number; color: string }; override?: { cardId: string; overrides: ComparisonCard["overrides"] } },
  ) {
    if (pending.current && pending.current.id !== id) void flush();
    const p = pending.current ?? (pending.current = { id, overrides: {} });
    if (edit.sampleText !== undefined) p.sampleText = edit.sampleText;
    if (edit.settings) p.settings = edit.settings;
    if (edit.override) p.overrides[edit.override.cardId] = edit.override.overrides;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }

  // Leaving the screen must not lose the last edit.
  useEffect(
    () => () => {
      void flush();
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [flush],
  );

  const refreshComparisons = useCallback(async () => {
    try {
      const result = await callCore<{ comparisons: ComparisonSummary[] }>("comparison.list");
      setComparisons(result.comparisons);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.comparisons.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ comparisons: ComparisonSummary[] }>("comparison.list")
            .then((r) => {
              if (r.comparisons.length > 0) setComparisons(r.comparisons);
            })
            .catch(() => undefined); // the first attempt already reported any real problem
        }, 1000);
      }
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refreshComparisons();
    const unlisten = onCoreEvent("application.started", () => refreshComparisons());
    return () => { unlisten.then((f) => f()); };
  }, [refreshComparisons]);

  // A comparison made from a template (on the Templates screen) must be in the list when you come back.
  useOnActivate(active, () => void refreshComparisons());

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

  /** `adopt` = this is a freshly opened comparison, so take its size/colour. A plain refresh (after adding a
   * font, say) must NOT reset the size you just dragged to. Text you typed but we haven't saved yet is kept. */
  const loadDetail = useCallback(async (id: string, adopt = false) => {
    try {
      const result = await callCore<ComparisonDetail>("comparison.get", { id });
      if (activeRef.current !== id) return; // you have moved on to another comparison
      const p = pending.current?.id === id ? pending.current : null;
      setDetail({
        comparison: { ...result.comparison, sampleText: p?.sampleText ?? result.comparison.sampleText },
        fonts: result.fonts.map((card) => (p && card.cardId in p.overrides ? { ...card, overrides: p.overrides[card.cardId] } : card)),
      });
      if (adopt) {
        const size = result.comparison.settings.fontSize ?? 48;
        const color = result.comparison.settings.color ?? "#e8e6e3";
        globals.current = { size, color };
        setGlobalSize(size);
        setGlobalColor(color);
      }
      setError(null);
    } catch (err) {
      if (activeRef.current === id) setError(describeError(err));
    } finally {
      if (adopt && activeRef.current === id) setOpening(false);
    }
  }, []);

  useEffect(() => {
    activeRef.current = activeId;
    setTemplateName(null);
    if (!activeId) return;
    setDetail(null); // never keep showing the previous comparison under the new one
    setOpening(true);
    setError(null);
    void loadDetail(activeId, true);
  }, [activeId, loadDetail]);

  function selectComparison(id: string) {
    void flush();
    setActiveId(id);
  }

  async function handleCreate() {
    try {
      const taken = new Set(comparisons.map((c) => c.name));
      let n = 1;
      while (taken.has(`Comparison ${n}`)) n++;
      const result = await callCore<{ comparison: ComparisonSummary }>("comparison.create", {
        name: `Comparison ${n}`,
        mode: "side_by_side",
        projectId: projectId || undefined,
      });
      await refreshComparisons();
      selectComparison(result.comparison.id);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleDelete(c: ComparisonSummary) {
    if (!window.confirm(`Delete "${c.name}"? Its fonts and settings are deleted with it.`)) return;
    try {
      if (pending.current?.id === c.id) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        pending.current = null;
      }
      await callCore("comparison.delete", { id: c.id });
      if (activeId === c.id) {
        setActiveId(null);
        setDetail(null);
      }
      await refreshComparisons();
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleSetMode(mode: ComparisonSummary["mode"]) {
    if (!activeId) return;
    try {
      await flush();
      await callCore("comparison.update", { id: activeId, mode });
      await loadDetail(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  function handleSampleTextChange(text: string) {
    if (!activeId) return;
    setDetail((d) => (d ? { ...d, comparison: { ...d.comparison, sampleText: text } } : d));
    queueEdit(activeId, { sampleText: text });
  }

  async function handleAddFont(fontId: string) {
    if (!activeId) return;
    try {
      await flush();
      await callCore("comparison.addFont", { comparisonId: activeId, fontId });
      setShowFontPicker(false);
      setFontQuery("");
      await loadDetail(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleRemoveCard(cardId: string) {
    if (!activeId) return;
    try {
      await flush();
      await callCore("comparison.removeFont", { cardId });
      await loadDetail(activeId);
    } catch (err) {
      setError(describeError(err));
    }
  }

  function handleOverride(cardId: string, overrides: ComparisonCard["overrides"]) {
    if (!activeId) return;
    setDetail((d) => (d ? { ...d, fonts: d.fonts.map((f) => (f.cardId === cardId ? { ...f, overrides } : f)) } : d));
    queueEdit(activeId, { override: { cardId, overrides } });
  }

  function handleGlobalSizeChange(size: number) {
    globals.current = { ...globals.current, size };
    setGlobalSize(size);
    if (activeId) queueEdit(activeId, { settings: { fontSize: size, color: globals.current.color } });
  }

  function handleGlobalColorChange(color: string) {
    globals.current = { ...globals.current, color };
    setGlobalColor(color);
    if (activeId) queueEdit(activeId, { settings: { fontSize: globals.current.size, color } });
  }

  async function handleSaveTemplate() {
    const name = (templateName ?? "").trim();
    if (!activeId || !name) return;
    setSavingTemplate(true);
    try {
      await flush();
      await callCore("template.saveFromComparison", { name, comparisonId: activeId });
      setTemplateName(null);
      flashNotice(`Saved as template “${name}”. You'll find it under Templates.`);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSavingTemplate(false);
    }
  }

  return (
    <div className="flex h-full">
      {/* Comparison list */}
      <div className="flex w-52 shrink-0 flex-col border-r border-hairline">
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Comparisons</h2>
          <div className="flex items-center gap-1.5">
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <button
              onClick={handleCreate}
              aria-label="New comparison"
              className="flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-elevated hover:text-ink"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[11px]" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {comparisons.map((c) => (
            <div
              key={c.id}
              className={`group flex w-full items-center gap-2 px-3 py-2 ${
                c.id === activeId ? "bg-elevated" : "hover:bg-elevated/50"
              }`}
            >
              <button
                onClick={() => selectComparison(c.id)}
                className={`flex flex-1 items-center gap-2 truncate text-left text-[12px] ${
                  c.id === activeId ? "text-ink" : "text-ink-muted"
                }`}
              >
                <FontAwesomeIcon icon={faTableColumns} className="shrink-0 text-[11px]" />
                <span className="truncate">{c.name}</span>
              </button>
              <button
                onClick={() => void handleDelete(c)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                title="Delete comparison"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {error && (
          <p role="alert" className="border-b border-danger/20 bg-danger/10 px-4 py-2 text-[12px] text-danger">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="border-b border-success/20 bg-success/10 px-4 py-2 text-[12px] text-success">
            {notice}
          </p>
        )}
        {!detail && opening ? (
          <p className="py-8 text-center text-[12px] text-ink-muted">Opening comparison…</p>
        ) : !detail ? (
          <EmptyState
            icon={faTableColumns}
            title="Comparison Studio"
            description="Create a comparison to set fonts side by side, overlaid, or in a grid - at matched sizes, with live typography controls."
            action={
              <button onClick={handleCreate} className="rounded-md bg-accent px-4 py-1.5 text-[12px] font-medium text-base">
                New comparison
              </button>
            }
          />
        ) : (
          <>
            <div className="border-b border-hairline px-4 py-2.5">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex gap-1">
                  {MODES.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => handleSetMode(m.id)}
                      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] transition-colors ${
                        detail.comparison.mode === m.id
                          ? "bg-elevated text-ink"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      <FontAwesomeIcon icon={m.icon} className="text-[10px]" />
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setTemplateName((n) => (n === null ? "" : null))}
                    className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
                  >
                    <FontAwesomeIcon icon={faBookmark} className="text-[10px]" />
                    Save as template
                  </button>
                  <button
                    onClick={() => { setShowFontPicker((v) => !v); setFontQuery(""); }}
                    className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-base"
                  >
                    <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
                    Add font
                  </button>
                </div>
              </div>

              {templateName !== null && (
                <form
                  className="mb-2.5 flex items-center gap-2 rounded-md bg-elevated p-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveTemplate();
                  }}
                >
                  <input
                    autoFocus
                    value={templateName}
                    onChange={(e) => setTemplateName(e.target.value)}
                    placeholder="Template name"
                    className="flex-1 rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                  />
                  <button
                    type="submit"
                    disabled={!templateName.trim() || savingTemplate}
                    className="rounded-md bg-accent px-3 py-1.5 text-[11px] font-medium text-base disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button type="button" onClick={() => setTemplateName(null)} className="text-[11px] text-ink-muted hover:text-ink">
                    Cancel
                  </button>
                </form>
              )}

              {showFontPicker && (
                <div className="mb-2.5 rounded-md bg-elevated p-2">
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
                      <p className="w-full py-1 text-center text-[11px] text-ink-muted">Searching…</p>
                    ) : (
                      fontSearchResults
                        .filter((f) => !detail.fonts.some((existing) => existing.fontId === f.id))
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
                      <p className="w-full py-1 text-center text-[11px] text-ink-muted">No fonts found.</p>
                    )}
                    {!fontQuery.trim() && (
                      <p className="w-full py-1 text-center text-[11px] text-ink-muted">Type to search fonts.</p>
                    )}
                  </div>
                </div>
              )}

              <input
                value={detail.comparison.sampleText}
                onChange={(e) => handleSampleTextChange(e.target.value)}
                className="mb-2 w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                placeholder="Sample text…"
              />

              <div className="flex items-center gap-3">
                <span className="text-[10px] text-ink-muted">Size</span>
                <input
                  type="range"
                  min={12}
                  max={140}
                  value={globalSize}
                  onChange={(e) => handleGlobalSizeChange(Number(e.target.value))}
                  className="w-32"
                />
                <span className="w-8 text-[10px] text-ink-muted">{globalSize}px</span>
                <input
                  type="color"
                  value={globalColor}
                  onChange={(e) => handleGlobalColorChange(e.target.value)}
                  className="h-5 w-7 rounded border border-hairline bg-transparent"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {detail.fonts.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-ink-muted">
                  No fonts in this comparison yet - click "Add font" above.
                </p>
              ) : detail.comparison.mode === "overlay" ? (
                <OverlayView cards={detail.fonts} sampleText={detail.comparison.sampleText} globalSize={globalSize} />
              ) : (
                <div
                  className={`grid gap-3 ${
                    detail.comparison.mode === "multi" ? "grid-cols-2 lg:grid-cols-3" : "grid-cols-1"
                  }`}
                >
                  {detail.fonts.map((card) => (
                    <Card
                      key={card.cardId}
                      card={card}
                      sampleText={detail.comparison.sampleText}
                      globalSize={globalSize}
                      globalColor={globalColor}
                      onRemove={() => handleRemoveCard(card.cardId)}
                      onOverride={(overrides) => handleOverride(card.cardId, overrides)}
                    />
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function OverlayView({
  cards,
  sampleText,
  globalSize,
}: {
  cards: ComparisonCard[];
  sampleText: string;
  globalSize: number;
}) {
  const [opacity, setOpacity] = useState(0.5);
  const colors = ["#c9a227", "#4472ca", "#b5484a", "#4f9d69", "#8b6fd1", "#6b7688"];

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <span className="text-[10px] text-ink-muted">Opacity</span>
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.05}
          value={opacity}
          onChange={(e) => setOpacity(Number(e.target.value))}
          className="w-32"
        />
      </div>
      <div className="relative flex min-h-40 items-center overflow-x-auto rounded-lg border border-hairline bg-base px-4">
        {cards.map((card, i) => (
          <OverlayLayer
            key={card.cardId}
            card={card}
            sampleText={sampleText}
            size={globalSize}
            color={colors[i % colors.length]}
            opacity={opacity}
          />
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-3">
        {cards.map((card, i) => (
          <span key={card.cardId} className="flex items-center gap-1.5 text-[10px] text-ink-muted">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: colors[i % colors.length] }} />
            {card.fileName}
          </span>
        ))}
      </div>
    </div>
  );
}

function OverlayLayer({
  card,
  sampleText,
  size,
  color,
  opacity,
}: {
  card: ComparisonCard;
  sampleText: string;
  size: number;
  color: string;
  opacity: number;
}) {
  const { fontFamily } = useFontFace(card.fontId);
  return (
    <span
      className="absolute whitespace-nowrap"
      style={{ fontFamily: fontFamily ?? undefined, fontSize: `${size}px`, color, opacity }}
    >
      {sampleText}
    </span>
  );
}
