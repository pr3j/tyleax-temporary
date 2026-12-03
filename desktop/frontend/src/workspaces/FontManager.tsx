import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faMagnifyingGlass,
  faRotate,
  faFont,
  faPlus,
  faXmark,
  faWaveSquare,
  faChevronLeft,
  faChevronRight,
  faToggleOff,
  faCheck,
  faFolderOpen,
  faGear,
  faLayerGroup,
  faPalette,
  faSliders,
  faHeart,
  faTrash,
  faPencil,
  faTags,
  faArrowRight,
  faArrowLeft,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, CoreCallError, onCoreEvent } from "../core/client";
import { onFocusLibrary } from "../core/libraryFocus";
import { useFontFace } from "../core/useFontFace";
import { useSettings, getSetting } from "../core/useSettings";
import { useJobs } from "../core/useJobs";
import { useSelection } from "../core/SelectionContext";
import { useBaskets, type BasketFontItem } from "../core/BasketContext";
import { BASKET_FONTS_MIME, basketFontMime } from "../core/basketDrag";
import { fontToObject, type FontSummary } from "../core/objectModel";
import { EmptyState } from "../components/ui/EmptyState";
import { ChartSearch, type AxisRanges, type SearchState } from "../components/fonts/ChartSearch";

const PAGE_SIZE = 100;
const PREVIEW_MIN = 16;
const PREVIEW_MAX = 256;
const AUTO_SCROLL_MIN = 120;
const AUTO_SCROLL_MAX = 10000;
const AUTO_SCROLL_PRESETS = [120, 250, 500, 1000, 2000, 3000, 5000, 10000];
const DEFAULT_AUTO_SCROLL_SPEED = 3000;
const DEFAULT_PREVIEW_COLOR = "#d7dae0";
const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "date", label: "Date" },
  { value: "mostUsed", label: "Most used" },
  { value: "liked", label: "Liked" },
  { value: "activated", label: "Activated" },
];

interface MatchExplanation {
  label: string;
  layer: "metadata" | "manual" | "computed";
}

interface SearchResultRow extends FontSummary {
  fontId: string;
  matchedBecause: MatchExplanation[];
}

const LAYER_STYLES: Record<string, string> = {
  metadata: "text-info",
  manual: "text-accent",
  computed: "text-success",
};

interface Library {
  id: string;
  name: string;
  rootPath: string;
}

interface FontTag {
  id: string;
  name: string;
  category: string | null;
}

function AddToMenu({
  fontId,
  onClose,
  onError,
}: {
  fontId: string;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [tab, setTab] = useState<"collections" | "brands">("collections");
  const [collections, setCollections] = useState<{ id: string; name: string }[]>([]);
  const [brandSystems, setBrandSystems] = useState<{ id: string; name: string }[]>([]);
  const [membership, setMembership] = useState<Set<string>>(new Set());
  const [fontRoles, setFontRoles] = useState<Record<string, string | null>>({});
  const [colQuery, setColQuery] = useState("");
  const [brandQuery, setBrandQuery] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fail = (err: unknown) =>
      onError(err instanceof CoreCallError ? err.reason || err.message : "Could not load collections and brand systems.");
    callCore<{ collections: { id: string; name: string }[] }>("collection.list")
      .then((r) => setCollections(r.collections))
      .catch(fail);
    callCore<{ brandSystems: { id: string; name: string }[] }>("brandsystem.list")
      .then((r) => setBrandSystems(r.brandSystems))
      .catch(fail);
    callCore<{ collections: { id: string; name: string }[] }>("collection.listForFont", { fontId })
      .then((r) => setMembership(new Set(r.collections.map((c) => c.id))))
      .catch(fail);
    callCore("brandsystem.getSystemsForFont", { fontId }).then((r: any) => {
      if (r && r.roles) setFontRoles(r.roles as Record<string, string | null>);
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontId]);

  async function toggleCollection(colId: string) {
    setBusy(true);
    try {
      if (membership.has(colId)) {
        await callCore("collection.removeFont", { collectionId: colId, fontId });
        setMembership((prev) => { const n = new Set(prev); n.delete(colId); return n; });
      } else {
        await callCore("collection.addFont", { collectionId: colId, fontId });
        setMembership((prev) => { const n = new Set(prev); n.add(colId); return n; });
      }
    } catch (err) {
      onError(err instanceof CoreCallError ? err.reason || err.message : "Could not update this collection.");
    } finally {
      setBusy(false);
    }
  }

  async function setBrandRole(brandId: string, role: string) {
    setBusy(true);
    try {
      await callCore("brandsystem.setFontRole", { id: brandId, fontId, role });
      setFontRoles((prev) => ({ ...prev, [brandId]: role }));
    } catch (err) {
      onError(err instanceof CoreCallError ? err.reason || err.message : "Could not update this brand role.");
    } finally {
      setBusy(false);
    }
  }

  const filteredCollections = collections.filter((c) =>
    c.name.toLowerCase().includes(colQuery.toLowerCase())
  );
  const filteredBrands = brandSystems.filter((b) =>
    b.name.toLowerCase().includes(brandQuery.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-30 flex items-start justify-center pt-16" onClick={onClose}>
      <div
        className="w-80 rounded-lg border border-hairline bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex border-b border-hairline">
          <button
            onClick={() => setTab("collections")}
            className={`flex-1 py-2 text-[11px] font-medium ${tab === "collections" ? "border-b-2 border-accent text-ink" : "text-ink-muted"}`}
          >
            <FontAwesomeIcon icon={faLayerGroup} className="mr-1.5 text-[10px]" />
            Collections
          </button>
          <button
            onClick={() => setTab("brands")}
            className={`flex-1 py-2 text-[11px] font-medium ${tab === "brands" ? "border-b-2 border-accent text-ink" : "text-ink-muted"}`}
          >
            <FontAwesomeIcon icon={faPalette} className="mr-1.5 text-[10px]" />
            Brand Systems
          </button>
        </div>

        {tab === "collections" && (
          <div className="p-2">
            <input
              value={colQuery}
              onChange={(e) => setColQuery(e.target.value)}
              placeholder="Search collections…"
              className="mb-2 w-full rounded border border-hairline bg-base px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
            />
            <div className="max-h-60 overflow-y-auto">
              {filteredCollections.map((c) => (
                <button
                  key={c.id}
                  onClick={() => !busy && toggleCollection(c.id)}
                  disabled={busy}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] transition ${
                    membership.has(c.id) ? "bg-accent/10 text-accent" : "text-ink-muted hover:bg-elevated"
                  }`}
                >
                  <FontAwesomeIcon icon={membership.has(c.id) ? faCheck : faPlus} className="w-3 text-[10px]" />
                  <span className="truncate">{c.name}</span>
                </button>
              ))}
              {filteredCollections.length === 0 && (
                <p className="py-4 text-center text-[11px] text-ink-muted">No collections found.</p>
              )}
            </div>
          </div>
        )}

        {tab === "brands" && (
          <div className="p-2">
            <input
              value={brandQuery}
              onChange={(e) => setBrandQuery(e.target.value)}
              placeholder="Search brand systems…"
              className="mb-2 w-full rounded border border-hairline bg-base px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
            />
            <div className="max-h-60 overflow-y-auto">
              {filteredBrands.map((b) => {
                const currentRole = fontRoles[b.id];
                return (
                  <div key={b.id} className="border-b border-hairline py-1 last:border-0">
                    <p className="px-2 py-1 text-[11px] font-medium text-ink">{b.name}</p>
                    <div className="flex gap-1 px-2 pb-1">
                      {["primary", "secondary", "accent"].map((role) => (
                        <button
                          key={role}
                          onClick={() => !busy && setBrandRole(b.id, role)}
                          disabled={busy}
                          className={`rounded px-2 py-0.5 text-[10px] capitalize ${
                            currentRole === role
                              ? "bg-accent text-base"
                              : "border border-hairline text-ink-muted hover:text-ink"
                          }`}
                        >
                          {role}
                        </button>
                      ))}
                      {currentRole && (
                        <button
                          onClick={() => !busy && setBrandRole(b.id, "")}
                          disabled={busy}
                          className="rounded px-2 py-0.5 text-[10px] text-ink-muted hover:text-danger"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredBrands.length === 0 && (
                <p className="py-4 text-center text-[11px] text-ink-muted">No brand systems found.</p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FontRow({
  font,
  previewText,
  previewFontSize,
  previewColor,
  previewAlign,
  previewDir,
  selected,
  multiSelected,
  highlighted,
  matchedBecause,
  onSelect,
  onToggleMulti,
  onShiftClick,
  onActivationChanged,
  onOpenInExplorer,
  onAddTo,
  onToggleFavorite,
  onRename,
  onDelete,
  onManageTags,
  onDragStart,
  onRef,
  onError,
}: {
  font: FontSummary;
  previewText: string;
  previewFontSize: number;
  previewColor: string;
  previewAlign: "left" | "center" | "right";
  previewDir: "ltr" | "rtl";
  selected: boolean;
  multiSelected: boolean;
  highlighted: boolean;
  matchedBecause?: MatchExplanation[];
  onSelect: () => void;
  onToggleMulti: () => void;
  onShiftClick: () => void;
  onActivationChanged: (activatedAt: string | null) => void;
  onOpenInExplorer: () => void;
  onAddTo: () => void;
  onToggleFavorite: () => void;
  onRename: () => void;
  onDelete: () => void;
  onManageTags: () => void;
  onDragStart: (e: React.DragEvent) => void;
  onRef: (el: HTMLDivElement | null) => void;
  onError: (message: string) => void;
}) {
  const [activating, setActivating] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const { fontFamily, loading: fontLoading } = useFontFace(loaded ? font.id : null);
  const rowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    let cancelled = false;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !cancelled) {
          setLoaded(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, []);

  async function handleToggle() {
    setActivating(true);
    try {
      const r = await callCore<{ font: { activatedAt: string | null; activationCount: number } }>(
        font.activatedAt ? "font.deactivate" : "font.activate",
        { id: font.id },
      );
      onActivationChanged(r.font.activatedAt ?? null);
    } catch (err) {
      // The row keeps its previous state, and the person is told why - the
      // core reports real reasons now (the OS rejected the font, the copy
      // failed, …). A silent no-op looked like a dead button.
      onError(
        err instanceof CoreCallError
          ? err.reason || err.message
          : `Could not ${font.activatedAt ? "deactivate" : "activate"} ${font.fileName}.`,
      );
    } finally {
      setActivating(false);
    }
  }

  return (
    <div
      ref={(el) => {
        rowRef.current = el;
        onRef(el);
      }}
      draggable
      onDragStart={onDragStart}
      className={`flex items-stretch gap-3 rounded-lg border p-2.5 transition-colors ${
        highlighted
          ? "border-accent ring-1 ring-accent/30"
          : multiSelected
            ? "border-accent/60 bg-accent/5"
            : selected
              ? "border-accent bg-elevated"
              : "border-hairline hover:bg-elevated/50"
      } ${multiSelected ? "cursor-grab" : ""}`}
    >
      <button
        onClick={(e) => {
          if (e.shiftKey) {
            e.preventDefault();
            onShiftClick();
          } else if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            onToggleMulti();
          } else {
            onSelect();
          }
        }}
        className="flex min-w-0 flex-1 items-stretch gap-3 text-left"
      >
        <div className="flex min-h-20 flex-1 items-center justify-start overflow-hidden rounded bg-base px-4">
          {fontLoading ? (
            <FontAwesomeIcon icon={faRotate} className="animate-spin text-ink-muted/30" />
          ) : fontFamily ? (
            <span
              className="truncate whitespace-nowrap"
              style={{
                fontFamily,
                fontSize: `${previewFontSize}px`,
                lineHeight: "1.2",
                color: previewColor,
                textAlign: previewAlign,
                direction: previewDir,
                width: "100%",
              }}
            >
              {previewText || "Aa Bb Gg"}
            </span>
          ) : (
            <FontAwesomeIcon icon={faFont} className="text-2xl text-ink-muted/30" />
          )}
        </div>
        <div className="flex min-w-0 flex-col justify-center py-1">
          <p className="truncate text-[12px] font-medium text-ink">{font.fileName}</p>
          <p className="truncate text-[11px] text-ink-muted">
            {font.styleName || "Regular"} · {font.weight}
            {font.isItalic ? " · Italic" : ""}
            {font.isVariable ? " · Variable" : ""}
          </p>
          <p className="mt-0.5 flex items-center gap-2 text-[10px] text-ink-muted/80">
            {font.activationCount ? `${font.activationCount}× activated` : "never activated"}
            {font.isFavorite && (
              <span className="text-accent">
                <FontAwesomeIcon icon={faHeart} className="text-[9px]" /> liked
              </span>
            )}
          </p>
          {matchedBecause && matchedBecause.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {matchedBecause.map((reason, i) => (
                <span key={i} className={`flex items-center gap-1 text-[9.5px] ${LAYER_STYLES[reason.layer]}`}>
                  <FontAwesomeIcon icon={faCheck} className="text-[7px]" />
                  {reason.label}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>

      <div className="flex shrink-0 flex-col items-stretch justify-center gap-1.5">
        <button
          onClick={handleToggle}
          disabled={activating}
          className={`flex items-center justify-center gap-1.5 rounded-md border px-3 py-1 text-[11px] transition disabled:opacity-50 ${
            font.activatedAt
              ? "border-accent bg-accent/10 text-accent"
              : "border-hairline text-ink-muted hover:text-ink"
          }`}
        >
          <FontAwesomeIcon
            icon={font.activatedAt ? faCheck : activating ? faRotate : faToggleOff}
            className={`text-[10px] ${activating ? "animate-spin" : ""}`}
          />
          {activating ? "…" : font.activatedAt ? "Active" : "Activate"}
        </button>
        <div className="flex items-center justify-center gap-1">
          <button
            onClick={onToggleFavorite}
            className={`flex h-6 w-6 items-center justify-center rounded border transition ${
              font.isFavorite
                ? "border-accent bg-accent/10 text-accent"
                : "border-hairline text-ink-muted hover:text-accent"
            }`}
            title={font.isFavorite ? "Unlike" : "Like"}
          >
            <FontAwesomeIcon icon={font.isFavorite ? faHeart : faHeart} className="text-[9px]" />
          </button>
          <button
            onClick={onManageTags}
            className="flex h-6 w-6 items-center justify-center rounded border border-hairline text-ink-muted hover:text-accent"
            title="Manage tags"
          >
            <FontAwesomeIcon icon={faTags} className="text-[9px]" />
          </button>
          <button
            onClick={onRename}
            className="flex h-6 w-6 items-center justify-center rounded border border-hairline text-ink-muted hover:text-ink"
            title="Rename"
          >
            <FontAwesomeIcon icon={faPencil} className="text-[9px]" />
          </button>
          <button
            onClick={onOpenInExplorer}
            className="flex h-6 w-6 items-center justify-center rounded border border-hairline text-ink-muted hover:text-ink"
            title="Show in File Explorer"
          >
            <FontAwesomeIcon icon={faFolderOpen} className="text-[9px]" />
          </button>
          <button
            onClick={onAddTo}
            className="flex h-6 w-6 items-center justify-center rounded border border-hairline text-ink-muted hover:text-accent"
            title="Add to collection or brand system"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[9px]" />
          </button>
          <button
            onClick={onDelete}
            className="flex h-6 w-6 items-center justify-center rounded border border-hairline text-ink-muted hover:text-danger"
            title="Delete (to Recycle Bin / Trash)"
          >
            <FontAwesomeIcon icon={faTrash} className="text-[9px]" />
          </button>
        </div>
      </div>
    </div>
  );
}

function TagBadge({
  tag,
  selected,
  onClick,
  onRemove,
}: {
  tag: { id: string; name: string; color?: string };
  selected: boolean;
  onClick: () => void;
  onRemove: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`group inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] transition ${
        selected
          ? "border-accent bg-accent/10 text-accent"
          : "border-hairline text-ink-muted hover:border-ink-muted/50"
      }`}
    >
      <span className="truncate max-w-24">{tag.name}</span>
      {selected && (
        <FontAwesomeIcon
          icon={faXmark}
          className="cursor-pointer text-[9px] opacity-0 group-hover:opacity-100"
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
        />
      )}
    </button>
  );
}

function Pagination({
  page,
  totalPages,
  total,
  onPrev,
  onNext,
  onPage,
}: {
  page: number;
  totalPages: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onPage: (p: number) => void;
}) {
  const [input, setInput] = useState("");
  if (totalPages <= 1) return null;
  const startRecord = (page - 1) * PAGE_SIZE + 1;
  const endRecord = Math.min(page * PAGE_SIZE, total);

  const pages: (number | "…")[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push("…");
    const start = Math.max(2, page - 1);
    const end = Math.min(totalPages - 1, page + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (page < totalPages - 2) pages.push("…");
    pages.push(totalPages);
  }

  function commit() {
    const parsed = parseInt(input, 10);
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= totalPages) {
      onPage(parsed);
    }
    setInput("");
  }

  return (
    <div className="flex items-center justify-between border-t border-hairline px-4 py-2">
      <p className="text-[11px] text-ink-muted">
        {startRecord}-{endRecord} of {total} · page {page} of {totalPages}
      </p>
      <div className="flex items-center gap-1">
        <button
          onClick={onPrev}
          disabled={page <= 1}
          className="rounded p-1 text-ink-muted hover:text-ink disabled:opacity-30"
          title="Previous page (←)"
        >
          <FontAwesomeIcon icon={faChevronLeft} className="text-[10px]" />
        </button>
        {pages.map((p, i) =>
          p === "…" ? (
            <span key={`ellipsis-${i}`} className="px-1 text-[11px] text-ink-muted/50">
              …
            </span>
          ) : (
            <button
              key={p}
              onClick={() => onPage(p)}
              className={`min-w-[24px] rounded px-1 py-0.5 text-[11px] ${
                p === page
                  ? "bg-accent/10 text-accent font-medium"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              {p}
            </button>
          ),
        )}
        <button
          onClick={onNext}
          disabled={page >= totalPages}
          className="rounded p-1 text-ink-muted hover:text-ink disabled:opacity-30"
          title="Next page (→)"
        >
          <FontAwesomeIcon icon={faChevronRight} className="text-[10px]" />
        </button>
        <div className="ml-1 flex items-center gap-1 border-l border-hairline pl-2">
          <span className="text-[10px] text-ink-muted">Go to</span>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setInput("");
            }}
            onBlur={commit}
            placeholder={String(page)}
            className="w-12 rounded border border-hairline bg-base px-1.5 py-0.5 text-center text-[11px] text-ink outline-none focus:border-accent"
          />
        </div>
      </div>
    </div>
  );
}

export function FontManager({ active = true }: { active?: boolean }) {
  const { settings, set: setSetting, setDebounced: setSettingDebounced } = useSettings();
  const { startJob } = useJobs();
  const { selected, select } = useSelection();
  const { updateFontActivation: updateBasketActivation } = useBaskets();

  const [fonts, setFonts] = useState<FontSummary[]>([]);
  const [why, setWhy] = useState<Record<string, MatchExplanation[]>>({});
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"all" | "activated">("all");
  const [showSettings, setShowSettings] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [searchState, setSearchState] = useState<SearchState>({ ranges: {}, scripts: [], isItalic: null, isVariable: null });
  const [importing, setImporting] = useState(false);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [selectedLibrary, setSelectedLibrary] = useState<string>("");
  const [allTags, setAllTags] = useState<FontTag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [addingFontId, setAddingFontId] = useState<string | null>(null);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [importDialog, setImportDialog] = useState<{ name: string; path: string; error: string | null } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FontSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [tagEditor, setTagEditor] = useState<{ fontId: string; fontName: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Typing in the search box used to run a search per keystroke; the list
  // follows the text a moment after the person stops typing.
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // Multi-selection (ctrl/shift) for dragging several fonts at once.
  const [multiSelected, setMultiSelected] = useState<Set<string>>(new Set());
  const anchorIndex = useRef<number | null>(null);

  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const highlightRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [autoScrollActive, setAutoScrollActive] = useState(false);
  const sortBy = getSetting(settings, "ui.manager.sortBy", "name");
  // Read straight from the settings (not copied into local state at mount, when they have not loaded yet - which meant
  // the saved speed was never restored). The store applies a change at once, so the slider still follows the drag.
  const autoScrollSpeed =
    parseInt(getSetting(settings, "ui.manager.autoScrollSpeed", String(DEFAULT_AUTO_SCROLL_SPEED)), 10) || DEFAULT_AUTO_SCROLL_SPEED;

  const previewText = getSetting(settings, "ui.manager.previewText", "");
  const previewFontSize = parseInt(getSetting(settings, "ui.manager.previewFontSize", "64"));
  const previewColor = getSetting(settings, "ui.manager.previewColor", DEFAULT_PREVIEW_COLOR);
  const previewAlign = getSetting(settings, "ui.manager.previewAlign", "left") as "left" | "center" | "right";
  const previewDir = getSetting(settings, "ui.manager.previewDir", "ltr") as "ltr" | "rtl";

  const updateSetting = useCallback(
    (key: string, value: string) => {
      setSetting(`ui.manager.${key}`, value);
    },
    [setSetting],
  );
  // For the values that change many times in a row (typing the preview text, dragging a slider or the colour picker).
  const updateSettingDebounced = useCallback(
    (key: string, value: string) => {
      setSettingDebounced(`ui.manager.${key}`, value);
    },
    [setSettingDebounced],
  );

  const noticeTimer = useRef<number | null>(null);
  const flashNotice = useCallback((message: string) => {
    setNotice(message);
    // Restart the clock: an earlier notice's timer used to clear a newer one early.
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2600);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(t);
  }, [query]);

  const activeRanges: AxisRanges = {};
  for (const [axis, sel] of Object.entries(searchState.ranges)) {
    if (sel && (sel.min != null || sel.max != null)) activeRanges[axis] = sel;
  }

  // Read through a ref, not a dependency: with `fonts.length` in the
  // dependency list every change of the list's length re-created fetchFonts,
  // which re-fired the fetch effect, so most page loads searched twice.
  const fontCountRef = useRef(0);
  fontCountRef.current = fonts.length;

  const fetchFonts = useCallback(
    async (p: number, q: string, sort: string) => {
      if (fontCountRef.current === 0) setLoading(true);
      try {
        setLoadError(null);
        const searchQuery: Record<string, unknown> = { offset: (Math.max(1, p) - 1) * PAGE_SIZE, limit: PAGE_SIZE };
        if (q.trim()) searchQuery.text = q.trim();
        // "" = all libraries. (This used to pin the view to the FIRST library
        // with no way to change it, so fonts in any other library never showed.)
        if (selectedLibrary) searchQuery.libraryId = selectedLibrary;
        if (selectedTagIds.length > 0) searchQuery.tagIds = selectedTagIds;
        if (view === "activated") searchQuery.activatedOnly = true;
        if (searchState.isItalic != null) searchQuery.isItalic = searchState.isItalic;
        if (searchState.isVariable != null) searchQuery.isVariable = searchState.isVariable;
        if (searchState.scripts.length > 0) searchQuery.scripts = searchState.scripts;
        const ranges: AxisRanges = {};
        for (const [axis, sel] of Object.entries(searchState.ranges)) {
          if (sel && (sel.min != null || sel.max != null)) ranges[axis] = sel;
        }
        if (Object.keys(ranges).length > 0) searchQuery.ranges = ranges;
        if (sort && sort !== "name") searchQuery.sortBy = sort;
        const r = await callCore<{ results: SearchResultRow[]; total: number }>("search.run", {
          query: searchQuery,
        });
        const mapped: FontSummary[] = r.results.map((res) => ({
          id: res.fontId,
          fileName: res.fileName,
          format: res.format,
          styleName: res.styleName,
          weight: res.weight,
          width: res.width,
          isItalic: res.isItalic,
          isVariable: res.isVariable,
          designer: res.designer,
          foundry: res.foundry,
          license: res.license,
          glyphCount: res.glyphCount,
          fileSize: res.fileSize,
          unicodeCoverage: res.unicodeCoverage,
          activatedAt: res.activatedAt,
          activationCount: res.activationCount ?? 0,
          isFavorite: res.isFavorite ?? false,
        }));
        setFonts(mapped);
        const explanations: Record<string, MatchExplanation[]> = {};
        for (const res of r.results) explanations[res.fontId] = res.matchedBecause;
        setWhy(explanations);
        setTotal(r.total);
        if (r.total > 0 && mapped.length === 0 && p > 1) {
          setPage(Math.max(1, Math.ceil(r.total / PAGE_SIZE)));
        }
      } catch (err) {
        const message =
          err instanceof CoreCallError ? err.reason || err.message : "Could not load fonts. Check data/logs/core.log.";
        setLoadError(message);
        // With a list already on screen the empty-state can't carry the
        // message, so say it here instead of failing silently.
        if (fontCountRef.current > 0) flashNotice(message);
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedLibrary, selectedTagIds, view, searchState],
  );

  const buildQuery = useCallback((): Record<string, unknown> => {
    const q: Record<string, unknown> = {};
    if (query.trim()) q.text = query.trim();
    if (selectedTagIds.length > 0) q.tagIds = selectedTagIds;
    if (searchState.isItalic != null) q.isItalic = searchState.isItalic;
    if (searchState.isVariable != null) q.isVariable = searchState.isVariable;
    if (searchState.scripts.length > 0) q.scripts = searchState.scripts;
    if (Object.keys(activeRanges).length > 0) q.ranges = activeRanges;
    return q;
  }, [query, selectedTagIds, searchState, activeRanges]);

  const applyQuery = useCallback(
    (q: Record<string, unknown>) => {
      setQuery((q.text as string) ?? "");
      const tagIds = (q.tagIds as string[]) ?? [];
      if (tagIds.length > 0) {
        setSelectedTagIds(tagIds);
      } else if (Array.isArray(q.tags)) {
        const names = q.tags as string[];
        setSelectedTagIds(
          allTags.filter((t) => names.includes(t.name)).map((t) => t.id),
        );
      } else {
        setSelectedTagIds([]);
      }
      setSearchState({
        ranges: (q.ranges as AxisRanges) ?? {},
        scripts: (q.scripts as string[]) ?? [],
        isItalic: (q.isItalic as boolean | null) ?? null,
        isVariable: (q.isVariable as boolean | null) ?? null,
      });
      setPage(1);
      setAdvancedOpen(true);
    },
    [allTags],
  );

  useEffect(() => {
    callCore<{ libraries: Library[] }>("library.list")
      .then((r) => setLibraries(r.libraries))
      .catch(() => undefined);
    callCore<{ tags: FontTag[] }>("classification.listTags")
      .then((r) => setAllTags(r.tags))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dashboard / Organizer "Use in Font Manager": filter to that library, from
  // the top. Unknown ids are ignored (the library may have been deleted).
  const librariesRef = useRef<Library[]>([]);
  librariesRef.current = libraries;
  useEffect(() => {
    return onFocusLibrary((libraryId) => {
      if (librariesRef.current.length > 0 && !librariesRef.current.some((l) => l.id === libraryId)) return;
      setSelectedLibrary(libraryId);
      setPage(1);
    });
  }, []);

  useEffect(() => {
    void fetchFonts(page, debouncedQuery, sortBy);
  }, [page, debouncedQuery, sortBy, fetchFonts]);

  useEffect(() => {
    if (view === "activated") setPage(1);
  }, [view]);

  // Auto-scroll: a light refresh that never unmounts the list, so the
  // scroll position survives re-orders and activation changes.
  const refreshKeepPosition = useCallback(() => {
    const scroller = scrollRef.current;
    const saved = scroller?.scrollTop ?? 0;
    fetchFonts(page, debouncedQuery, sortBy).then(() => {
      requestAnimationFrame(() => {
        if (scrollRef.current) scrollRef.current.scrollTop = saved;
      });
    });
  }, [fetchFonts, page, debouncedQuery, sortBy]);

  useEffect(() => {
    const unlisten = onCoreEvent<{ jobType: string }>("job.completed", (payload) => {
      if (payload?.jobType === "library.scan") {
        setImporting(false);
        refreshKeepPosition();
      }
    });
    // A scan that FAILS (folder missing, drive unplugged) or is cancelled
    // never emits job.completed, so the Import button used to stay on
    // "Scanning…" - disabled - until the app was restarted.
    const unlistenFailed = onCoreEvent<{ jobType: string; message?: string }>("job.failed", (payload) => {
      if (payload?.jobType === "library.scan") {
        setImporting(false);
        flashNotice(`The scan failed: ${payload.message ?? "unknown error"}.`);
      }
    });
    const unlistenCancelled = onCoreEvent<{ jobType: string }>("job.cancelled", (payload) => {
      if (payload?.jobType === "library.scan") {
        setImporting(false);
        refreshKeepPosition();
      }
    });
    return () => {
      unlisten.then((f) => f());
      unlistenFailed.then((f) => f());
      unlistenCancelled.then((f) => f());
    };
  }, [refreshKeepPosition, flashNotice]);

  // Keyboard shortcuts - only when this workspace is the visible one.
  // ← / → change page; Space toggles auto-scroll. Never hijack typing.
  useEffect(() => {
    if (!active) return;
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setPage((p) => {
          const max = Math.max(1, Math.ceil(total / PAGE_SIZE));
          return Math.min(max, p + 1);
        });
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPage((p) => Math.max(1, p - 1));
      } else if (e.key === " ") {
        e.preventDefault();
        toggleAutoScroll();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, total]);

  function handleImportScan(libraryId: string) {
    setImportMenuOpen(false);
    setImporting(true);
    startJob("library.scan", { libraryId }).catch(() => {
      setImporting(false);
      flashNotice("Could not start the scan - see Jobs for details.");
    });
  }

  async function handleCreateLibrary() {
    if (!importDialog) return;
    const name = importDialog.name.trim();
    const path = importDialog.path.trim();
    if (!name || !path) {
      setImportDialog({ ...importDialog, error: "Both a name and a folder path are required." });
      return;
    }
    let created: Library;
    try {
      created = (await callCore<{ library: Library }>("library.create", { name, rootPath: path, libraryType: "personal" })).library;
    } catch (err) {
      setImportDialog({
        ...importDialog,
        error: err instanceof CoreCallError ? err.reason || err.message : String(err),
      });
      return;
    }
    // The library now exists. Whatever happens next must not look like the
    // creation failed (the dialog used to re-open with an error, and a retry
    // would try to create it a second time).
    setImportDialog(null);
    try {
      const libs = await callCore<{ libraries: Library[] }>("library.list");
      setLibraries(libs.libraries);
    } catch {
      setLibraries((prev) => [...prev, created]);
    }
    // Keep showing everything. Only if the list was filtered to one library
    // switch to the new one, so what was just imported is visible.
    if (selectedLibrary) setSelectedLibrary(created.id);
    setImporting(true);
    try {
      await startJob("library.scan", { libraryId: created.id });
    } catch {
      setImporting(false);
      flashNotice(`"${created.name}" was added, but the scan couldn't start - use Import → Rescan.`);
    }
  }

  function handleRowClick(font: FontSummary, index: number) {
    highlightRef.current = font.id;
    select(fontToObject(font));
    setMultiSelected(new Set([font.id]));
    anchorIndex.current = index;
  }

  function handleToggleMulti(font: FontSummary, index: number) {
    setMultiSelected((prev) => {
      const next = new Set(prev);
      if (next.has(font.id)) next.delete(font.id);
      else next.add(font.id);
      return next;
    });
    anchorIndex.current = index;
  }

  function handleShiftClick(_font: FontSummary, index: number) {
    const anchor = anchorIndex.current ?? 0;
    const start = Math.min(anchor, index);
    const end = Math.max(anchor, index);
    const range = fonts.slice(start, end + 1).map((f) => f.id);
    setMultiSelected(new Set(range));
  }

  function handleDragStart(font: FontSummary, e: React.DragEvent) {
    const ids = multiSelected.has(font.id)
      ? [...multiSelected]
      : [font.id];
    const items: BasketFontItem[] = [];
    for (const id of ids) {
      const f = fonts.find((x) => x.id === id);
      if (!f) continue;
      items.push({
        fontId: f.id,
        fileName: f.fileName,
        styleName: f.styleName,
        weight: f.weight,
        isItalic: f.isItalic,
        isVariable: f.isVariable,
        format: f.format,
        activatedAt: f.activatedAt,
        addedAt: new Date().toISOString(),
      });
    }
    e.dataTransfer.setData(
      BASKET_FONTS_MIME,
      JSON.stringify({ fontIds: items.map((i) => i.fontId), items }),
    );
    e.dataTransfer.effectAllowed = "copy";
    // Also written per font for any older drop target that reads them.
    for (const item of items) {
      const { fontId, addedAt: _addedAt, ...meta } = item;
      e.dataTransfer.setData(basketFontMime(fontId), JSON.stringify(meta));
    }
  }

  function handleActivationChanged(font: FontSummary, activatedAt: string | null) {
    setFonts((prev) =>
      prev.map((f) => {
        if (f.id !== font.id) return f;
        return {
          ...f,
          activatedAt,
          activationCount: (f.activationCount ?? 0) + (activatedAt ? 1 : 0),
        };
      }),
    );
    updateBasketActivation(font.id, activatedAt);
    refreshKeepPosition();
  }

  async function handleToggleFavorite(font: FontSummary) {
    const next = !font.isFavorite;
    setFonts((prev) => prev.map((f) => (f.id === font.id ? { ...f, isFavorite: next } : f)));
    try {
      await callCore("font.setFavorite", { id: font.id, favorite: next });
    } catch {
      setFonts((prev) => prev.map((f) => (f.id === font.id ? { ...f, isFavorite: !next } : f)));
    }
  }

  async function handleRename(name: string) {
    if (!renameTarget) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setRenameTarget(null);
      return;
    }
    try {
      const r = await callCore<{ font: { fileName: string } }>("font.rename", {
        id: renameTarget.id,
        newName: trimmed,
      });
      setFonts((prev) =>
        prev.map((f) => (f.id === renameTarget.id ? { ...f, fileName: r.font.fileName } : f)),
      );
      flashNotice("Font renamed.");
    } catch (err) {
      if (err instanceof CoreCallError) flashNotice(err.reason || err.message);
    }
    setRenameTarget(null);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const r = await callCore<{ recycled: boolean }>("font.delete", { id: deleteTarget.id });
      flashNotice(
        r.recycled
          ? `${deleteTarget.fileName} moved to the Recycle Bin / Trash.`
          : `${deleteTarget.fileName} removed from the library, but its file couldn't be moved to the Recycle Bin / Trash (it may already be missing).`,
      );
      setMultiSelected((prev) => { const n = new Set(prev); n.delete(deleteTarget.id); return n; });
      refreshKeepPosition();
    } catch (err) {
      if (err instanceof CoreCallError) flashNotice(err.reason || err.message);
    } finally {
      setDeleteBusy(false);
      setDeleteTarget(null);
    }
  }

  function handleCloseSettings() {
    setShowSettings(false);
  }

  function handlePreviewTextChange(value: string) {
    updateSettingDebounced("previewText", value);
  }

  function handlePreviewFontSizeChange(value: number) {
    updateSettingDebounced("previewFontSize", String(value));
  }

  function handlePreviewColorChange(value: string) {
    updateSettingDebounced("previewColor", value);
  }

  function handleAutoScrollSpeedChange(value: number) {
    updateSettingDebounced("autoScrollSpeed", String(value));
  }

  function toggleAutoScroll() {
    if (autoScrollActive) {
      if (autoScrollTimer.current) {
        clearInterval(autoScrollTimer.current);
        autoScrollTimer.current = null;
      }
      setAutoScrollActive(false);
    } else {
      setAutoScrollActive(true);
    }
  }

  useEffect(() => {
    if (autoScrollActive && scrollRef.current) {
      const step = 2;
      const intervalMs = Math.max(4, autoScrollSpeed / 100);
      autoScrollTimer.current = setInterval(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollBy({ top: step });
        }
      }, intervalMs);
    }
    return () => {
      if (autoScrollTimer.current) {
        clearInterval(autoScrollTimer.current);
        autoScrollTimer.current = null;
      }
    };
  }, [autoScrollActive, autoScrollSpeed]);

  function handleTagRemove(tagId: string) {
    setSelectedTagIds((prev) => prev.filter((id) => id !== tagId));
    setPage(1);
  }

  // At least 1: with zero results Math.ceil(0 / PAGE_SIZE) is 0, and clamping
  // against that sent the page to 0 (offset = -PAGE_SIZE) - see the keyboard
  // handler. The pager itself hides when totalPages <= 1, so this is unchanged on screen.
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const availableTags = allTags
    .filter((t) => !selectedTagIds.includes(t.id))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <h2 className="text-[13px] font-semibold text-ink">Font Manager</h2>
          <div className="flex items-center gap-0.5 rounded-md border border-hairline bg-base p-0.5">
            {(["all", "activated"] as const).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`rounded px-2 py-0.5 text-[11px] transition ${
                  view === v ? "bg-accent/10 text-accent" : "text-ink-muted hover:text-ink"
                }`}
              >
                {v === "all" ? "All" : "Activated"}
              </button>
            ))}
          </div>
          {libraries.length > 1 && (
            <select
              value={selectedLibrary}
              onChange={(e) => {
                setSelectedLibrary(e.target.value);
                setPage(1);
              }}
              title="Show fonts from"
              className="max-w-40 rounded-md border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
            >
              <option value="">All libraries</option>
              {libraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.name}
                </option>
              ))}
            </select>
          )}
          <select
            value={sortBy}
            onChange={(e) => {
              updateSetting("sortBy", e.target.value);
              setPage(1);
            }}
            title="Sort fonts"
            className="rounded-md border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <div className="relative">
            <FontAwesomeIcon
              icon={faMagnifyingGlass}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted"
            />
            <input
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              placeholder="Search fonts…"
              className="w-52 rounded-md border border-hairline bg-base py-1.5 pl-7 pr-2 text-[12px] text-ink outline-none placeholder:text-ink-muted/50 focus:border-accent"
            />
          </div>
          <div className="flex items-center gap-1">
            {selectedTagIds.map((tagId) => {
              const tag = allTags.find((t) => t.id === tagId);
              if (!tag) return null;
              return (
                <TagBadge
                  key={tag.id}
                  tag={{ id: tag.id, name: tag.name }}
                  selected
                  onClick={() => handleTagRemove(tag.id)}
                  onRemove={() => handleTagRemove(tag.id)}
                />
              );
            })}
            {availableTags.length > 0 && (
              <div className="relative">
                <button
                  onClick={() => setShowTagPicker(!showTagPicker)}
                  className="flex items-center gap-1 rounded-full border border-dashed border-hairline px-2.5 py-0.5 text-[10px] text-ink-muted hover:text-ink"
                >
                  <FontAwesomeIcon icon={faPlus} className="text-[8px]" />
                  Tag
                </button>
                {showTagPicker && (
                  <div className="absolute left-0 top-full z-20 mt-1 w-44 rounded-lg border border-hairline bg-surface shadow-xl">
                    {availableTags.map((tag) => (
                      <button
                        key={tag.id}
                        onClick={() => {
                          setSelectedTagIds((prev) => [...prev, tag.id]);
                          setShowTagPicker(false);
                          setPage(1);
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] text-ink-muted hover:bg-elevated"
                      >
                        <span className="truncate">{tag.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {multiSelected.size > 1 && (
            <span className="rounded bg-accent/10 px-2 py-1 text-[10.5px] font-medium text-accent">
              {multiSelected.size} selected
            </span>
          )}
          <button
            onClick={() => setAdvancedOpen((v) => !v)}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${
              advancedOpen || Object.keys(activeRanges).length > 0 || searchState.scripts.length > 0 || searchState.isItalic != null || searchState.isVariable != null
                ? "border-accent bg-accent/10 text-accent"
                : "border-hairline text-ink-muted hover:text-ink"
            }`}
            title="Chart search - contrast, weight, proportion, x-height"
          >
            <FontAwesomeIcon icon={faSliders} className="text-[10px]" />
            Filters
          </button>
          <button
            onClick={toggleAutoScroll}
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] transition ${
              autoScrollActive
                ? "border-accent bg-accent/10 text-accent"
                : "border-hairline text-ink-muted hover:text-ink"
            }`}
            title="Toggle auto-scroll (Space)"
          >
            <FontAwesomeIcon icon={faWaveSquare} className="text-[10px]" />
            {autoScrollActive ? "Stop" : "Auto-scroll"}
          </button>
          <div className="relative">
            <button
              onClick={() => setImportMenuOpen((v) => !v)}
              disabled={importing}
              className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink disabled:opacity-50"
              title="Import fonts"
            >
              <FontAwesomeIcon icon={importing ? faRotate : faPlus} className={`text-[10px] ${importing ? "animate-spin" : ""}`} />
              {importing ? "Scanning…" : "Import"}
            </button>
            {importMenuOpen && !importing && (
              <div className="absolute right-0 top-full z-20 mt-1 w-56 rounded-lg border border-hairline bg-surface py-1 shadow-xl">
                {libraries.length === 0 ? (
                  <p className="px-3 py-1.5 text-[11px] text-ink-muted">
                    No libraries yet - add one to import fonts.
                  </p>
                ) : (
                  libraries.map((lib) => (
                    <button
                      key={lib.id}
                      onClick={() => handleImportScan(lib.id)}
                      className="block w-full truncate px-3 py-1.5 text-left text-[11px] text-ink-muted hover:bg-elevated"
                    >
                      Rescan {lib.name}
                    </button>
                  ))
                )}
                <button
                  onClick={() => { setImportMenuOpen(false); setImportDialog({ name: "", path: "", error: null }); }}
                  className="block w-full px-3 py-1.5 text-left text-[11px] font-medium text-accent hover:bg-elevated"
                >
                  + Add a new font folder…
                </button>
              </div>
            )}
          </div>
          <button
            onClick={() => setShowSettings(!showSettings)}
            className={`rounded-md border p-1.5 ${showSettings ? "border-accent text-accent" : "border-hairline text-ink-muted hover:text-ink"}`}
            title="Preview settings"
          >
            <FontAwesomeIcon icon={faGear} className="text-[11px]" />
          </button>
        </div>
      </div>

      {advancedOpen && (
        <ChartSearch
          libraryId={selectedLibrary || undefined}
          state={searchState}
          onChange={(patch) => {
            setSearchState((prev) => ({ ...prev, ...patch }));
            setPage(1);
          }}
          buildQuery={buildQuery}
          applyQuery={applyQuery}
          onSearch={() => setPage(1)}
        />
      )}

      {showSettings && (
        <div className="border-b border-hairline bg-elevated/30 px-4 py-3">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <div className="w-56">
              <label className="mb-1 block text-[10px] text-ink-muted">Preview Text</label>
              <input
                value={previewText}
                onChange={(e) => handlePreviewTextChange(e.target.value)}
                placeholder="Aa Bb Gg"
                className="w-full rounded border border-hairline bg-base px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
              />
            </div>
            <div className="w-40">
              <label className="mb-1 block text-[10px] text-ink-muted">
                Font Size: {previewFontSize}px
              </label>
              <input
                type="range"
                min={PREVIEW_MIN}
                max={PREVIEW_MAX}
                value={previewFontSize}
                onChange={(e) => handlePreviewFontSizeChange(Number(e.target.value))}
                className="w-full"
              />
            </div>
            <div className="w-32">
              <label className="mb-1 block text-[10px] text-ink-muted">Preview Color</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={previewColor}
                  onChange={(e) => handlePreviewColorChange(e.target.value)}
                  className="h-7 w-9 cursor-pointer rounded border border-hairline bg-base"
                />
                <input
                  value={previewColor}
                  onChange={(e) => handlePreviewColorChange(e.target.value)}
                  className="w-full rounded border border-hairline bg-base px-2 py-1 font-mono text-[10px] text-ink outline-none focus:border-accent"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-ink-muted">Align</label>
              <div className="flex gap-1">
                {(["left", "center", "right"] as const).map((align) => (
                  <button
                    key={align}
                    onClick={() => updateSetting("previewAlign", align)}
                    className={`rounded border px-2 py-1 text-[10px] capitalize ${
                      previewAlign === align
                        ? "border-accent bg-accent/10 text-accent"
                        : "border-hairline text-ink-muted hover:text-ink"
                    }`}
                  >
                    {align}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-ink-muted">Direction</label>
              <div className="flex gap-1">
                {(["ltr", "rtl"] as const).map((dir) => (
                  <button
                    key={dir}
                    onClick={() => updateSetting("previewDir", dir)}
                    className={`rounded border px-2 py-1 text-[10px] uppercase ${
                      previewDir === dir
                        ? "border-accent bg-accent/10 text-accent"
                        : "border-hairline text-ink-muted hover:text-ink"
                    }`}
                  >
                    {dir}
                  </button>
                ))}
              </div>
            </div>
            <div className="w-44">
              <label className="mb-1 block text-[10px] text-ink-muted">
                Auto-scroll: {autoScrollSpeed}ms
              </label>
              <input
                type="range"
                min={AUTO_SCROLL_MIN}
                max={AUTO_SCROLL_MAX}
                value={autoScrollSpeed}
                onChange={(e) => handleAutoScrollSpeedChange(Number(e.target.value))}
                className="w-full"
              />
              <div className="mt-1 flex flex-wrap gap-1">
                {AUTO_SCROLL_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    onClick={() => handleAutoScrollSpeedChange(preset)}
                    className={`rounded px-1.5 py-0.5 text-[9px] ${
                      autoScrollSpeed === preset
                        ? "bg-accent/15 text-accent"
                        : "border border-hairline text-ink-muted hover:text-ink"
                    }`}
                  >
                    {preset}ms
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1 text-[10px] text-ink-muted/70">
              <FontAwesomeIcon icon={faArrowLeft} className="text-[8px]" /> /{" "}
              <FontAwesomeIcon icon={faArrowRight} className="text-[8px]" /> page · Space auto-scroll
            </div>
            <button
              onClick={handleCloseSettings}
              className="rounded p-1 text-ink-muted hover:text-ink"
            >
              <FontAwesomeIcon icon={faXmark} className="text-[12px]" />
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="border-b border-accent/30 bg-accent/10 px-4 py-1.5 text-[11px] text-accent">
          {notice}
        </div>
      )}

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-2"
      >
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <FontAwesomeIcon icon={faRotate} className="animate-spin text-2xl text-ink-muted/30" />
          </div>
        ) : loadError && fonts.length === 0 ? (
          <EmptyState
            icon={faFont}
            title="Couldn't load fonts"
            description={loadError}
            action={
              <button
                onClick={() => void fetchFonts(page, debouncedQuery, sortBy)}
                className="rounded-md bg-accent px-4 py-1.5 text-[12px] font-medium text-base"
              >
                Try again
              </button>
            }
          />
        ) : fonts.length === 0 ? (
          <EmptyState
            icon={faFont}
            title="No fonts found"
            description={query ? "Try a different search query." : "Import fonts to get started."}
            action={!query ? (
              <button
                onClick={() => setImportDialog({ name: "", path: "", error: null })}
                className="rounded-md bg-accent px-4 py-1.5 text-[12px] font-medium text-base"
              >
                Import Fonts
              </button>
            ) : undefined}
          />
        ) : (
          <div className="flex flex-col gap-2">
            {fonts.map((font, index) => (
              <FontRow
                key={font.id}
                font={font}
                previewText={previewText}
                previewFontSize={previewFontSize}
                previewColor={previewColor}
                previewAlign={previewAlign}
                previewDir={previewDir}
                selected={selected?.id === font.id && !multiSelected.has(font.id)}
                multiSelected={multiSelected.has(font.id)}
                highlighted={highlightRef.current === font.id}
                matchedBecause={why[font.id]}
                onSelect={() => handleRowClick(font, index)}
                onToggleMulti={() => {
                  if (multiSelected.has(font.id)) anchorIndex.current = index;
                  handleToggleMulti(font, index);
                }}
                onShiftClick={() => handleShiftClick(font, index)}
                onActivationChanged={(at) => handleActivationChanged(font, at)}
                onOpenInExplorer={() => callCore("font.revealInExplorer", { id: font.id }).catch((err) => {
                  if (err instanceof CoreCallError) flashNotice(err.reason || err.message);
                })}
                onAddTo={() => setAddingFontId(font.id)}
                onToggleFavorite={() => handleToggleFavorite(font)}
                onRename={() => setRenameTarget({ id: font.id, name: font.fileName.replace(/\.[^.]+$/, "") })}
                onDelete={() => setDeleteTarget(font)}
                onManageTags={() => setTagEditor({ fontId: font.id, fontName: font.fileName })}
                onDragStart={(e) => handleDragStart(font, e)}
                onRef={(el) => rowRefs.current.set(font.id, el)}
                onError={flashNotice}
              />
            ))}
          </div>
        )}
      </div>

      <Pagination
        page={page}
        totalPages={totalPages}
        total={total}
        onPrev={() => setPage((p) => Math.max(1, p - 1))}
        onNext={() => setPage((p) => Math.min(totalPages, p + 1))}
        onPage={(p) => setPage(p)}
      />

      {addingFontId && (
        <AddToMenu fontId={addingFontId} onClose={() => setAddingFontId(null)} onError={flashNotice} />
      )}

      {importDialog && (
        <ImportDialog
          dialog={importDialog}
          onChange={(patch) => setImportDialog((prev) => prev ? { ...prev, ...patch } : prev)}
          onCancel={() => setImportDialog(null)}
          onCreate={handleCreateLibrary}
        />
      )}

      {renameTarget && (
        <RenameDialog
          initial={renameTarget.name}
          onCancel={() => setRenameTarget(null)}
          onSave={(name) => handleRename(name)}
        />
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40" onClick={() => setDeleteTarget(null)}>
          <div
            className="w-80 rounded-lg border border-hairline bg-surface p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-2 text-[13px] font-medium text-ink">Delete “{deleteTarget.fileName}”?</p>
            <p className="mb-3 text-[11px] leading-relaxed text-ink-muted">
              The file is moved to your Recycle Bin (Windows) or Trash (macOS and Linux) - nothing is permanently lost. Its
              record, tags, and links are removed from Tyleax.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="rounded px-3 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={deleteBusy}
                className="rounded bg-danger/90 px-3 py-1 text-[11px] font-medium text-base disabled:opacity-50"
              >
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {tagEditor && (
        <TagEditorDialog
          fontId={tagEditor.fontId}
          fontName={tagEditor.fontName}
          onClose={() => setTagEditor(null)}
          onTagsChanged={() => {
            callCore<{ tags: FontTag[] }>("classification.listTags").then((r) => setAllTags(r.tags));
            refreshKeepPosition();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small dialogs used by Font Manager
// ---------------------------------------------------------------------------

function ImportDialog({
  dialog,
  onChange,
  onCancel,
  onCreate,
}: {
  dialog: { name: string; path: string; error: string | null };
  onChange: (patch: { name?: string; path?: string; error?: string | null }) => void;
  onCancel: () => void;
  onCreate: () => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40" onClick={onCancel}>
      <div
        className="w-96 rounded-lg border border-hairline bg-surface p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-3 text-[13px] font-medium text-ink">Add a font folder</p>
        <label className="mb-1 block text-[10px] text-ink-muted">Library name</label>
        <input
          autoFocus
          value={dialog.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="e.g. Design Fonts"
          className="mb-3 w-full rounded border border-hairline bg-base px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
        />
        <label className="mb-1 block text-[10px] text-ink-muted">
          Folder path (paste a full path, e.g. C:\Users\You\Fonts)
        </label>
        <input
          value={dialog.path}
          onChange={(e) => onChange({ path: e.target.value })}
          placeholder="C:\path\to\fonts"
          className="mb-3 w-full rounded border border-hairline bg-base px-2 py-1.5 font-mono text-[11px] text-ink outline-none focus:border-accent"
        />
        {dialog.error && (
          <p className="mb-3 rounded border border-danger/30 bg-danger/10 px-2 py-1.5 text-[11px] text-danger">
            {dialog.error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="rounded px-3 py-1.5 text-[11px] text-ink-muted hover:text-ink"
          >
            Cancel
          </button>
          <button
            onClick={onCreate}
            className="rounded-md bg-accent px-3 py-1.5 text-[11px] font-medium text-base"
          >
            Create & scan
          </button>
        </div>
      </div>
    </div>
  );
}

function RenameDialog({
  initial,
  onCancel,
  onSave,
}: {
  initial: string;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40" onClick={onCancel}>
      <div
        className="w-96 rounded-lg border border-hairline bg-surface p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-3 text-[13px] font-medium text-ink">Rename font</p>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSave(value);
            if (e.key === "Escape") onCancel();
          }}
          className="w-full rounded border border-hairline bg-base px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
        />
        <p className="mt-1 text-[10px] text-ink-muted">
          The file on disk is renamed too (extension is kept).
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <button onClick={onCancel} className="rounded px-3 py-1 text-[11px] text-ink-muted hover:text-ink">
            Cancel
          </button>
          <button
            onClick={() => onSave(value)}
            className="rounded-md bg-accent px-3 py-1 text-[11px] font-medium text-base"
          >
            Rename
          </button>
        </div>
      </div>
    </div>
  );
}

interface TagWithImportance {
  id: string;
  name: string;
  category: string | null;
  color: string | null;
  importance: number;
}

function TagEditorDialog({
  fontId,
  fontName,
  onClose,
  onTagsChanged,
}: {
  fontId: string;
  fontName: string;
  onClose: () => void;
  onTagsChanged: () => void;
}) {
  const [tags, setTags] = useState<TagWithImportance[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("custom");
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    callCore<{ tags: TagWithImportance[] }>("classification.getForFont", { fontId })
      .then((r) => setTags(r.tags))
      .catch(() => {});
  }, [fontId]);

  useEffect(() => {
    load();
    callCore<{ categories: string[] }>("classification.listCategories")
      .then((r) => setCategories(r.categories))
      .catch(() => {});
  }, [load]);

  async function addTag() {
    const name = newName.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      await callCore("classification.tagFont", {
        fontId,
        tagName: name,
        category: newCategory === "custom" ? null : newCategory,
        importance: 3,
      });
      setNewName("");
      load();
      onTagsChanged();
    } catch (err) {
      if (err instanceof CoreCallError) {
        window.alert(err.reason || err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function removeTag(tagId: string) {
    await callCore("classification.untagFont", { fontId, tagId }).catch(() => {});
    load();
    onTagsChanged();
  }

  async function saveTagRename(tag: TagWithImportance) {
    const name = editingValue.trim();
    if (!name) {
      setEditingTagId(null);
      return;
    }
    try {
      await callCore("classification.renameTag", { tagId: tag.id, newName: name, newCategory: tag.category });
      load();
      onTagsChanged();
    } catch (err) {
      if (err instanceof CoreCallError) window.alert(err.reason || err.message);
    }
    setEditingTagId(null);
  }

  async function deleteTagGlobal(tag: TagWithImportance) {
    if (!window.confirm(`Delete tag "${tag.name}" from every font?`)) return;
    await callCore("classification.deleteTag", { tagId: tag.id }).catch(() => {});
    load();
    onTagsChanged();
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 pt-20" onClick={onClose}>
      <div
        className="w-96 rounded-lg border border-hairline bg-surface shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
          <p className="truncate text-[12px] font-medium text-ink">Tags - {fontName}</p>
          <button onClick={onClose} className="rounded p-1 text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} className="text-[11px]" />
          </button>
        </div>
        <div className="p-3">
          <div className="mb-3 max-h-56 space-y-1 overflow-y-auto">
            {tags.length === 0 && (
              <p className="py-2 text-center text-[11px] text-ink-muted">No tags yet.</p>
            )}
            {tags.map((tag) => (
              <div key={tag.id} className="flex items-center gap-2 rounded border border-hairline px-2 py-1.5">
                {editingTagId === tag.id ? (
                  <input
                    autoFocus
                    value={editingValue}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveTagRename(tag);
                      if (e.key === "Escape") setEditingTagId(null);
                    }}
                    className="min-w-0 flex-1 rounded border border-accent bg-base px-1.5 py-0.5 text-[11px] text-ink outline-none"
                  />
                ) : (
                  <button
                    onClick={() => {
                      setEditingTagId(tag.id);
                      setEditingValue(tag.name);
                    }}
                    className="min-w-0 flex-1 truncate text-left text-[11px] text-ink"
                    title="Click to rename"
                  >
                    <FontAwesomeIcon icon={faTags} className="mr-1.5 text-[9px] text-ink-muted" />
                    {tag.name}
                    {tag.category && (
                      <span className="ml-1.5 text-[9px] text-ink-muted/60">({tag.category})</span>
                    )}
                  </button>
                )}
                <button
                  onClick={() => removeTag(tag.id)}
                  className="rounded p-0.5 text-ink-muted hover:text-danger"
                  title="Remove from this font"
                >
                  <FontAwesomeIcon icon={faXmark} className="text-[9px]" />
                </button>
                <button
                  onClick={() => deleteTagGlobal(tag)}
                  className="rounded p-0.5 text-ink-muted hover:text-danger"
                  title="Delete tag from every font"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[9px]" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") addTag(); }}
              placeholder="New tag…"
              className="min-w-0 flex-1 rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className="rounded border border-hairline bg-surface px-1.5 py-1 text-[10px] text-ink outline-none"
            >
              {["custom", ...categories.filter((c) => c !== "custom")].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <button
              onClick={addTag}
              disabled={busy}
              className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-base disabled:opacity-50"
            >
              Add
            </button>
          </div>
          <p className="mt-2 text-[9.5px] text-ink-muted/70">
            Click a tag name to rename it. Tags are searchable from Font Manager's search bar.
          </p>
        </div>
      </div>
    </div>
  );
}