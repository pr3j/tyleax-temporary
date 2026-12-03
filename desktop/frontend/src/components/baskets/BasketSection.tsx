import { useCallback, useMemo, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faArrowUpRightFromSquare,
  faBasketShopping,
  faMagnifyingGlass,
  faPlus,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { useBaskets } from "../../core/BasketContext";
import { isBasketDrag, parseBasketDrag } from "../../core/basketDrag";
import { BasketPanel } from "./BasketPanel";

/**
 * The sidebar's BASKET tool. Same fixed box as TODO and NOTES: title row,
 * search row, and a two-row list that scrolls internally. It is a real
 * drop target for Font Manager drags - dragenter/dragover watch only the
 * MIME types (data is unreadable until the drop), and drop adds the fonts.
 * The full basket panel (previews, activation, project export) opens from
 * the arrow button instead of living in the sidebar where it used to
 * push everything else out of the window.
 */
export function BasketSection() {
  const {
    baskets,
    activeBasket,
    activeBasketId,
    setActiveBasketId,
    createBasket,
    addFonts,
    removeFont,
  } = useBaskets();
  const [query, setQuery] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);

  const fonts = useMemo(() => {
    const list = activeBasket?.fonts ?? [];
    const needle = query.trim().toLowerCase();
    return needle ? list.filter((f) => f.fileName.toLowerCase().includes(needle)) : list;
  }, [activeBasket, query]);

  const acceptsDrag = useCallback((e: React.DragEvent) => isBasketDrag(e.dataTransfer), []);

  const handleDragEnter = useCallback(
    (e: React.DragEvent) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(true);
    },
    [acceptsDrag],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    },
    [acceptsDrag],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOver(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      const items = parseBasketDrag(e.dataTransfer);
      if (items.length > 0) addFonts(items);
    },
    [acceptsDrag, addFonts],
  );

  return (
    <section
      className={`side-tool ${dragOver ? "side-tool-drop" : ""}`}
      aria-label="Basket"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="side-tool-title">
        <FontAwesomeIcon icon={faBasketShopping} className="text-[10px] text-ink-muted" />
        <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">BASKET</span>
        <span className="text-[9px] text-ink-muted/60">{activeBasket?.fonts.length ?? 0}</span>
        {baskets.length > 1 && (
          <select
            value={activeBasketId ?? ""}
            onChange={(e) => setActiveBasketId(e.target.value)}
            title="Active basket"
            className="h-4 min-w-0 flex-1 rounded border border-hairline bg-base px-1 text-[9px] text-ink outline-none focus:border-accent"
          >
            {baskets.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={() => createBasket("Basket")}
          title="New basket"
          className="ml-auto flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-accent"
        >
          <FontAwesomeIcon icon={faPlus} className="text-[9px]" />
        </button>
        <button
          onClick={() => setManageOpen(true)}
          title="Open basket panel"
          className="flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-accent"
        >
          <FontAwesomeIcon icon={faArrowUpRightFromSquare} className="text-[8px]" />
        </button>
      </div>

      <div className="side-tool-search">
        <FontAwesomeIcon
          icon={faMagnifyingGlass}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[8px] text-ink-muted/60"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search basket fonts..."
          className="side-tool-input"
        />
      </div>

      <div className="side-tool-list">
        {fonts.length === 0 ? (
          <p className="px-1.5 text-[9px] leading-6 text-ink-muted/60">
            {dragOver ? "Drop to add to basket" : "Drag fonts here from Font Manager."}
          </p>
        ) : (
          fonts.map((font) => (
            <div key={font.fontId} className="side-tool-row group hover:bg-elevated/60">
              <span className="min-w-0 flex-1 truncate text-[9.5px] text-ink" title={font.fileName}>
                {font.fileName}
              </span>
              <button
                onClick={() => removeFont(font.fontId)}
                title="Remove from basket"
                className="hidden shrink-0 text-ink-muted/60 hover:text-danger group-hover:block"
              >
                <FontAwesomeIcon icon={faXmark} className="text-[8px]" />
              </button>
            </div>
          ))
        )}
      </div>

      {manageOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={() => setManageOpen(false)}
        >
          <div
            className="flex max-h-[80vh] w-80 flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-hairline px-3 py-2">
              <span className="text-[12px] font-semibold text-ink">Basket</span>
              <button
                onClick={() => setManageOpen(false)}
                title="Close"
                className="flex h-5 w-5 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-ink"
              >
                <FontAwesomeIcon icon={faXmark} className="text-[11px]" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <BasketPanel />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
