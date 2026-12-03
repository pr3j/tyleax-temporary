import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faBasketShopping,
  faPlus,
  faXmark,
  faRotate,
  faFolderOpen,
  faTrash,
  faPencil,
  faCheck,
  faFileExport,
  faChevronDown,
} from "@fortawesome/free-solid-svg-icons";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import { useBaskets, type Basket, type BasketFontItem } from "../../core/BasketContext";
import { isBasketDrag, parseBasketDrag } from "../../core/basketDrag";
import { useFontFace } from "../../core/useFontFace";
import { useSettings, getSetting } from "../../core/useSettings";

/**
 * A scrollable drop target in the left sidebar. Fonts dragged out of
 * Font Manager land here; each entry has its own preview (basket-wide
 * preview text/color, per-font size), an activate toggle, "send to
 * project", open-in-explorer, and removal.
 */

const DEFAULT_BASKET_PREVIEW = "Aa Bb Gg Xx Yy";
const DEFAULT_BASKET_COLOR = "#d7dae0";

function BasketItem({
  item,
  previewText,
  previewColor,
  defaultSize,
  onActivated,
  onRemoved,
}: {
  item: BasketFontItem;
  previewText: string;
  previewColor: string;
  defaultSize: number;
  onActivated: (activatedAt: string | null) => void;
  onRemoved: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [size, setSize] = useState<number>(defaultSize);
  const [busy, setBusy] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  // What the last click on this font's buttons did: a refusal is explained, a success is confirmed.
  const [message, setMessage] = useState<{ kind: "error" | "note"; text: string } | null>(null);
  const { fontFamily, loading: fontLoading } = useFontFace(loaded ? item.fontId : null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || loaded) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setLoaded(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loaded]);

  // Refresh the real activation state from the core so the toggle is
  // never stale, regardless of when the font was dropped here.
  useEffect(() => {
    let cancelled = false;
    callCore<{ font: BasketFontItem & { activatedAt: string | null } }>("font.get", { id: item.fontId })
      .then((r) => {
        if (!cancelled && r?.font) onActivated(r.font.activatedAt ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.fontId]);

  async function toggleActive() {
    const activating = !item.activatedAt;
    setBusy(true);
    setMessage(null);
    try {
      const r = await callCore<{ font: { activatedAt: string | null } }>(
        activating ? "font.activate" : "font.deactivate",
        { id: item.fontId },
      );
      onActivated(r.font.activatedAt ?? null);
    } catch (err) {
      // The row keeps its previous state - and says why, instead of the button silently doing nothing.
      setMessage({ kind: "error", text: `Couldn't ${activating ? "activate" : "deactivate"} ${item.fileName}: ${describeError(err)}` });
    } finally {
      setBusy(false);
    }
  }

  async function loadProjects() {
    setProjectsOpen((v) => !v);
    if (!projectsOpen) {
      setProjectsError(null);
      try {
        const r = await callCore<{ projects: { id: string; name: string }[] }>("project.list");
        setProjects(r.projects);
      } catch (err) {
        setProjects([]);
        setProjectsError(`Couldn't load projects: ${describeError(err)}`);
      }
    }
  }

  async function sendToProject(project: { id: string; name: string }) {
    setMessage(null);
    try {
      await callCore("project.addFont", { projectId: project.id, fontId: item.fontId });
      setMessage({ kind: "note", text: `Added to “${project.name}”.` });
      setProjectsOpen(false);
    } catch (err) {
      // Stay open (it did not work) so it can be retried or another project picked.
      setMessage({ kind: "error", text: `Couldn't add it to “${project.name}”: ${describeError(err)}` });
    }
  }

  async function revealInExplorer() {
    setMessage(null);
    try {
      await callCore("font.revealInExplorer", { id: item.fontId });
    } catch (err) {
      setMessage({ kind: "error", text: `Couldn't show ${item.fileName}: ${describeError(err)}` });
    }
  }

  return (
    <div ref={containerRef} className="border-b border-hairline px-2 py-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-[10.5px] font-medium text-ink">{item.fileName}</p>
            {item.isItalic && <span className="text-[8.5px] text-ink-muted">italic</span>}
            {item.isVariable && <span className="text-[8.5px] text-ink-muted">variable</span>}
          </div>
          <button
            onClick={() => setLoaded(true)}
            className="mt-1 flex h-10 w-full items-center overflow-hidden rounded bg-base px-2 text-left"
            style={{ color: previewColor }}
            title="Click to load if the preview hasn't shown yet"
          >
            {fontLoading ? (
              <FontAwesomeIcon icon={faRotate} className="animate-spin text-[9px] text-ink-muted/30" />
            ) : fontFamily ? (
              <span
                className="truncate whitespace-nowrap"
                style={{ fontFamily, fontSize: `${size}px`, lineHeight: 1.2 }}
              >
                {previewText || DEFAULT_BASKET_PREVIEW}
              </span>
            ) : (
              <span className="text-[9px] text-ink-muted/40">Load preview</span>
            )}
          </button>
          <input
            type="range"
            min={12}
            max={96}
            value={size}
            onChange={(e) => setSize(Number(e.target.value))}
            className="mt-1 w-full"
            title={`Preview size: ${size}px`}
          />
        </div>
        <div className="flex shrink-0 flex-col items-center gap-1">
          <button
            onClick={toggleActive}
            disabled={busy}
            title={item.activatedAt ? "Deactivate" : "Activate"}
            className={`rounded px-1.5 py-0.5 text-[9px] transition ${
              item.activatedAt
                ? "bg-accent/15 text-accent"
                : "border border-hairline text-ink-muted hover:text-ink"
            }`}
          >
            {item.activatedAt ? "Active" : "Activate"}
          </button>
          <div className="relative">
            <button
              onClick={loadProjects}
              title="Send to project"
              className="flex h-5 w-5 items-center justify-center rounded border border-hairline text-ink-muted hover:text-accent"
            >
              <FontAwesomeIcon icon={faFileExport} className="text-[8px]" />
            </button>
            {projectsOpen && (
              <div className="absolute right-0 top-full z-30 mt-1 w-40 rounded-md border border-hairline bg-surface p-1 shadow-xl">
                <p className="px-2 py-1 text-[9px] font-medium uppercase tracking-wide text-ink-muted">
                  Send to
                </p>
                {projectsError ? (
                  <p role="alert" className="px-2 py-1 text-[9.5px] text-danger">{projectsError}</p>
                ) : (
                  projects.length === 0 && <p className="px-2 py-1 text-[9.5px] text-ink-muted/60">No projects yet</p>
                )}
                {projects.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => sendToProject(p)}
                    className="block w-full truncate rounded px-2 py-1 text-left text-[10px] text-ink-muted hover:bg-elevated"
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            onClick={() => void revealInExplorer()}
            title="Show in File Explorer"
            className="flex h-5 w-5 items-center justify-center rounded border border-hairline text-ink-muted hover:text-ink"
          >
            <FontAwesomeIcon icon={faFolderOpen} className="text-[8px]" />
          </button>
          <button
            onClick={onRemoved}
            title="Remove from basket"
            className="flex h-5 w-5 items-center justify-center rounded border border-hairline text-ink-muted hover:text-danger"
          >
            <FontAwesomeIcon icon={faXmark} className="text-[8px]" />
          </button>
        </div>
      </div>
      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`mt-1 text-[9.5px] ${message.kind === "error" ? "text-danger" : "text-ink-muted"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
}

function BasketRow({
  basket,
  active,
  onSelect,
  onRename,
  onDelete,
}: {
  basket: Basket;
  active: boolean;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(basket.name);

  if (editing) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              onRename(value);
              setEditing(false);
            }
            if (e.key === "Escape") setEditing(false);
          }}
          className="min-w-0 flex-1 rounded border border-accent bg-base px-1.5 py-0.5 text-[10.5px] text-ink outline-none"
        />
        <button onClick={() => { onRename(value); setEditing(false); }} className="text-accent">
          <FontAwesomeIcon icon={faCheck} className="text-[9px]" />
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={onSelect}
      className={`group flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-left text-[10.5px] transition ${
        active ? "bg-elevated text-ink" : "text-ink-muted hover:bg-elevated/60 hover:text-ink"
      }`}
    >
      <FontAwesomeIcon icon={faBasketShopping} className={`w-3 text-[9px] ${active ? "text-accent" : ""}`} />
      <span className="truncate">{basket.name}</span>
      <span className="ml-auto text-[8.5px] text-ink-muted/60">{basket.fonts.length}</span>
      <span className="hidden items-center gap-1 group-hover:flex">
        <span
          role="button"
          onClick={(e) => { e.stopPropagation(); setEditing(true); }}
          className="text-ink-muted hover:text-ink"
          title="Rename basket"
        >
          <FontAwesomeIcon icon={faPencil} className="text-[8px]" />
        </span>
        <span
          role="button"
          onClick={(e) => { e.stopPropagation(); onDelete(); }}
          className="text-ink-muted hover:text-danger"
          title="Delete basket"
        >
          <FontAwesomeIcon icon={faTrash} className="text-[8px]" />
        </span>
      </span>
    </button>
  );
}

export function BasketPanel() {
  const {
    baskets,
    activeBasket,
    activeBasketId,
    setActiveBasketId,
    createBasket,
    renameBasket,
    deleteBasket,
    deleteAllBaskets,
    addFonts,
    removeFont,
    clearBasket,
    updateFontActivation,
  } = useBaskets();
  // The preview controls fire on every keystroke / slider tick: the screen follows at once, the write waits for a pause.
  const { settings, setDebounced: setSetting } = useSettings();
  const [dragOver, setDragOver] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  const previewText = getSetting(settings, "ui.basket.previewText", DEFAULT_BASKET_PREVIEW);
  const previewColor = getSetting(settings, "ui.basket.previewColor", DEFAULT_BASKET_COLOR);
  const previewSize = parseInt(getSetting(settings, "ui.basket.previewFontSize", "24"), 10);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!isBasketDrag(e.dataTransfer)) return;
      e.preventDefault();
      setDragOver(false);
      const items = parseBasketDrag(e.dataTransfer);
      if (items.length > 0) addFonts(items);
    },
    [addFonts],
  );

  return (
    <div
      onDragEnter={(e) => {
        if (!isBasketDrag(e.dataTransfer)) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragOver={(e) => {
        if (!isBasketDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={handleDrop}
      className={`shrink-0 border-t border-hairline ${dragOver ? "bg-accent/5" : ""}`}
    >
      <div className="flex items-center gap-1 px-2 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-ink-muted hover:text-ink"
            title="Toggle baskets"
          >
            <FontAwesomeIcon icon={faChevronDown} className={`text-[8px] transition-transform ${expanded ? "" : "-rotate-90"}`} />
            <FontAwesomeIcon icon={faBasketShopping} className="text-[10px]" />
            Baskets
          </button>
          {baskets.length > 0 && (
            <span className="text-[9px] text-ink-muted/60">
              {activeBasket ? activeBasket.fonts.length : 0}
            </span>
          )}
        </div>
        <button
          onClick={() => createBasket("New basket")}
          title="New basket"
          className="rounded p-1 text-ink-muted hover:text-accent"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
        </button>
        {baskets.length > 0 && (
          <button
            onClick={() => setConfirmDeleteAll(true)}
            title="Delete all baskets"
            className="rounded p-1 text-ink-muted hover:text-danger"
          >
            <FontAwesomeIcon icon={faTrash} className="text-[9px]" />
          </button>
        )}
        <button
          onClick={() => setExpanded((v) => !v)}
          title="Collapse"
          className="rounded p-1 text-ink-muted hover:text-ink"
        >
          <FontAwesomeIcon icon={faXmark} className="text-[9px]" />
        </button>
      </div>

      {expanded && (
        <div className="max-h-[42vh] overflow-y-auto">
          {dragOver && (
            <p className="mx-2 mb-1 rounded border border-dashed border-accent/60 bg-accent/10 px-2 py-2 text-center text-[9.5px] text-accent">
              Drop to add to basket
            </p>
          )}
          {baskets.length === 0 && (
            <p className="px-3 py-2 text-[9.5px] leading-relaxed text-ink-muted/70">
              Drag fonts here from Font Manager to compare them side by side.
            </p>
          )}

          {baskets.length > 0 && (
            <div className="mb-1 px-1.5">
              {baskets.map((b) => (
                <BasketRow
                  key={b.id}
                  basket={b}
                  active={b.id === activeBasketId}
                  onSelect={() => setActiveBasketId(b.id)}
                  onRename={(name) => renameBasket(b.id, name)}
                  onDelete={() => deleteBasket(b.id)}
                />
              ))}
            </div>
          )}

          {activeBasket && (
            <>
              <div className="flex items-center gap-2 border-y border-hairline bg-elevated/40 px-2 py-1.5">
                <label className="min-w-0 flex-1">
                  <input
                    value={previewText}
                    onChange={(e) => setSetting("ui.basket.previewText", e.target.value)}
                    placeholder={DEFAULT_BASKET_PREVIEW}
                    className="w-full rounded border border-hairline bg-base px-1.5 py-0.5 text-[9.5px] text-ink outline-none focus:border-accent"
                    title="Basket preview text"
                  />
                </label>
                <input
                  type="color"
                  value={previewColor}
                  onChange={(e) => setSetting("ui.basket.previewColor", e.target.value)}
                  className="h-5 w-6 cursor-pointer rounded border border-hairline bg-base"
                  title="Basket preview color"
                />
                <input
                  type="range"
                  min={12}
                  max={96}
                  value={previewSize}
                  onChange={(e) => setSetting("ui.basket.previewFontSize", e.target.value)}
                  className="w-14"
                  title="Default preview size"
                />
              </div>

              <div className="flex items-center justify-between px-2 py-1">
                <span className="text-[9px] uppercase tracking-wide text-ink-muted">
                  {activeBasket.name} · {activeBasket.fonts.length}
                </span>
                {activeBasket.fonts.length > 0 && (
                  <button
                    onClick={() => clearBasket()}
                    className="text-[9px] text-ink-muted hover:text-danger"
                  >
                    Clear
                  </button>
                )}
              </div>

              {activeBasket.fonts.length === 0 ? (
                <p className="px-2 pb-2 text-[9.5px] text-ink-muted/60">
                  Empty - drag fonts in to compare.
                </p>
              ) : (
                activeBasket.fonts.map((item) => (
                  <BasketItem
                    key={item.fontId}
                    item={item}
                    previewText={previewText}
                    previewColor={previewColor}
                    defaultSize={previewSize}
                    onActivated={(at) => updateFontActivation(item.fontId, at)}
                    onRemoved={() => removeFont(item.fontId)}
                  />
                ))
              )}
            </>
          )}
        </div>
      )}

      {confirmDeleteAll && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40" onClick={() => setConfirmDeleteAll(false)}>
          <div
            className="w-72 rounded-lg border border-hairline bg-surface p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-2 text-[12px] font-medium text-ink">Delete all baskets?</p>
            <p className="mb-3 text-[11px] text-ink-muted">
              Every basket and its fonts will be removed. This cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmDeleteAll(false)}
                className="rounded px-3 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                onClick={() => { deleteAllBaskets(); setConfirmDeleteAll(false); }}
                className="rounded bg-danger/90 px-3 py-1 text-[11px] font-medium text-base"
              >
                Delete all
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}