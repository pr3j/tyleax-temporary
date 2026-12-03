import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPlus, faImages, faTrash, faImage, faMagnifyingGlass, faTriangleExclamation, faRotate } from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useFontFace } from "../core/useFontFace";
import { EmptyState } from "../components/ui/EmptyState";
import { ProjectPicker } from "../components/ui/ProjectPicker";

interface Board {
  id: string;
  name: string;
}

type ItemType = "text" | "color" | "font_sample" | "image";
type ItemContent = {
  text?: string;
  hex?: string;
  fontId?: string;
  fontName?: string;
  path?: string;
  mime?: string;
  dataUri?: string;
};

interface BoardItem {
  id: string;
  itemType: ItemType;
  content: ItemContent;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FontOption {
  id: string;
  fileName: string;
}

/** The core refuses bigger images (MAX_IMAGE_BYTES in core/engine/methods/moodboards.py). Checking here too means a
 * 40 MB photo is turned down at once instead of being read, encoded and sent first. Keep the two in step. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_ITEM_SIZES: Record<ItemType, { width: number; height: number }> = {
  text: { width: 120, height: 80 },
  color: { width: 80, height: 80 },
  font_sample: { width: 140, height: 90 },
  image: { width: 160, height: 120 },
};

function TextItem({
  content,
  editing,
  onSave,
}: {
  content: BoardItem["content"];
  editing: boolean;
  onSave: (content: ItemContent) => void;
}) {
  const [value, setValue] = useState(content.text ?? "");
  useEffect(() => { setValue(content.text ?? ""); }, [content.text]);

  if (editing) {
    return (
      <textarea
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => onSave({ text: value })}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSave({ text: value }); } }}
        className="h-full w-full resize-none bg-transparent p-2 text-[12px] text-ink outline-none"
      />
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden p-2 text-center text-[12px] text-ink">
      {content.text}
    </div>
  );
}

function ColorItem({
  content,
  editing,
  onSave,
}: {
  content: BoardItem["content"];
  editing: boolean;
  onSave: (content: ItemContent) => void;
}) {
  const [value, setValue] = useState(content.hex ?? "#000000");
  useEffect(() => { setValue(content.hex ?? "#000000"); }, [content.hex]);

  if (editing) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <input
          autoFocus
          type="color"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => onSave({ hex: value })}
          className="h-12 w-16 cursor-pointer border-0 bg-transparent"
        />
      </div>
    );
  }

  return (
    <div className="h-full w-full" style={{ backgroundColor: content.hex }}>
      <span className="absolute bottom-1 left-1.5 font-mono text-[9px] text-white/90 mix-blend-difference">
        {content.hex}
      </span>
    </div>
  );
}

function FontSampleItem({
  content,
  editing,
  onSave,
}: {
  content: BoardItem["content"];
  editing: boolean;
  onSave: (content: ItemContent) => void;
}) {
  const { fontFamily } = useFontFace(content.fontId ?? null);
  const [value, setValue] = useState(content.text ?? "Aa");
  useEffect(() => { setValue(content.text ?? "Aa"); }, [content.text]);

  if (editing) {
    return (
      <textarea
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => onSave({ ...content, text: value })}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); onSave({ ...content, text: value }); } }}
        className="h-full w-full resize-none bg-transparent p-2 text-[12px] text-ink outline-none"
      />
    );
  }

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-base p-2">
      <span
        style={{ fontFamily: fontFamily ?? undefined }}
        className="max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-2xl text-ink"
      >
        {content.text ?? "Aa"}
      </span>
      {content.fontName && (
        <span className="absolute bottom-1 left-1.5 max-w-[90%] truncate font-mono text-[9px] text-ink-muted">
          {content.fontName}
        </span>
      )}
    </div>
  );
}

function ImageItem({ content }: { content: BoardItem["content"] }) {
  const [dataUri, setDataUri] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    if (!content.path) return;
    setFailed(false);
    setDataUri(null);
    callCore<{ dataUri: string }>("moodboard.getImage", { path: content.path })
      .then((r) => setDataUri(r.dataUri))
      .catch(() => setFailed(true));
  }, [content.path]);

  useEffect(() => {
    if (content.dataUri) {
      setDataUri(content.dataUri);
    } else if (content.path) {
      load();
    }
  }, [content.path, content.dataUri, load]);

  if (failed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-base">
        <FontAwesomeIcon icon={faImage} className="text-xl text-ink-muted/40" />
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={load}
          className="rounded border border-hairline px-2 py-0.5 text-[10px] text-ink-muted hover:text-ink"
        >
          Retry image
        </button>
      </div>
    );
  }
  if (!dataUri) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-base">
        <FontAwesomeIcon icon={faImage} className="text-2xl text-ink-muted/30" />
      </div>
    );
  }
  return (
    <div className="h-full w-full overflow-hidden bg-base">
      <img src={dataUri} alt="" className="h-full w-full object-contain" />
    </div>
  );
}

export function Moodboards() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [items, setItems] = useState<BoardItem[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [fontQuery, setFontQuery] = useState("");
  const [fontSearchResults, setFontSearchResults] = useState<FontOption[]>([]);
  const [fontSearching, setFontSearching] = useState(false);
  const [showFontSearch, setShowFontSearch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState("");
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const isPanning = useRef(false);
  const lastPanPos = useRef({ x: 0, y: 0 });
  const dragState = useRef<
    | { itemId: string; mode: "move"; offsetX: number; offsetY: number; before: Geometry; latest: Geometry }
    | { itemId: string; mode: "resize"; startX: number; startY: number; startW: number; startH: number; minW: number; minH: number; before: Geometry; latest: Geometry }
    | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const retried = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fontSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchRequest = useRef(0);
  const activeRef = useRef<string | null>(null);
  const editingRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (errorTimer.current) clearTimeout(errorTimer.current);
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  function showError(message: string) {
    setError(message);
    if (errorTimer.current) clearTimeout(errorTimer.current);
    errorTimer.current = setTimeout(() => setError(null), 6000);
  }

  const refreshBoards = useCallback(async () => {
    try {
      const result = await callCore<{ boards: Board[] }>("moodboard.listBoards");
      setBoards(result.boards);
      // The core can still be starting when this screen first opens: ask once more a second later.
      if (!retried.current && result.boards.length === 0) {
        retried.current = true;
        retryTimer.current = setTimeout(() => {
          callCore<{ boards: Board[] }>("moodboard.listBoards")
            .then((r) => {
              if (r.boards.length > 0) setBoards(r.boards);
            })
            .catch(() => undefined); // the first attempt already reported any real problem
        }, 1000);
      }
    } catch (err) {
      showError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void refreshBoards();
    const unlisten = onCoreEvent("application.started", () => refreshBoards());
    return () => { unlisten.then((f) => f()); };
  }, [refreshBoards]);

  /** Reads a board's items. An answer for a board you have already left is thrown away. */
  const refreshItems = useCallback(async (boardId: string) => {
    try {
      const result = await callCore<{ items: BoardItem[] }>("moodboard.listItems", { boardId });
      if (activeRef.current === boardId) setItems(result.items);
    } catch (err) {
      if (activeRef.current === boardId) {
        setItems([]);
        showError(describeError(err));
      }
    }
  }, []);

  useEffect(() => {
    activeRef.current = activeId;
    editingRef.current = null;
    setEditingItemId(null);
    setItems([]); // never keep showing the previous board's items under the new board
    setPanX(0);
    setPanY(0);
    if (activeId) void refreshItems(activeId);
  }, [activeId, refreshItems]);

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
          showError(describeError(err));
        }
      } finally {
        if (mine === searchRequest.current) setFontSearching(false);
      }
    }, 250);
    return () => { if (fontSearchTimer.current) clearTimeout(fontSearchTimer.current); };
  }, [fontQuery]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const result = await callCore<{ board: Board }>("moodboard.createBoard", { name: trimmed, projectId: projectId || undefined });
      setName("");
      setShowForm(false);
      await refreshBoards();
      setActiveId(result.board.id);
    } catch (err) {
      showError(describeError(err));
    }
  }

  async function handleDeleteBoard(b: Board) {
    if (!window.confirm(`Delete the board "${b.name}" and everything on it?`)) return;
    try {
      await callCore("moodboard.deleteBoard", { id: b.id });
      if (activeId === b.id) setActiveId(null);
      await refreshBoards();
    } catch (err) {
      showError(describeError(err));
    }
  }

  async function addItem(itemType: ItemType, content: ItemContent) {
    if (!activeId) return false;
    try {
      await callCore("moodboard.addItem", {
        boardId: activeId,
        itemType,
        content,
        x: 40 + Math.random() * 60,
        y: 40 + Math.random() * 60,
        width: itemType === "color" ? 100 : 180,
        height: itemType === "color" ? 100 : 110,
      });
      await refreshItems(activeId);
      return true;
    } catch (err) {
      showError(describeError(err));
      return false;
    }
  }

  async function handleAddImage(file: File) {
    if (!activeId) return;
    if (file.size > MAX_IMAGE_BYTES) {
      showError(`"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB - over the ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit for moodboard images.`);
      return;
    }
    setUploading(true);
    try {
      const reader = new FileReader();
      const base64data = await new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          const result = reader.result as string;
          const comma = result.indexOf(",");
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const ext = file.name.split(".").pop() || "png";
      const { content } = await callCore<{ content: { path: string; mime: string } }>(
        "moodboard.uploadImage", { data: base64data, extension: ext },
      );
      await addItem("image", content);
    } catch (err) {
      showError(describeError(err));
    } finally {
      setUploading(false);
    }
  }

  function handleImageFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleAddImage(file);
    e.target.value = "";
  }

  async function handleDeleteItem(itemId: string) {
    try {
      await callCore("moodboard.deleteItem", { id: itemId });
    } catch (err) {
      showError(describeError(err));
      return;
    }
    if (activeId) await refreshItems(activeId);
  }

  function startEditing(itemId: string) {
    editingRef.current = itemId;
    setEditingItemId(itemId);
  }

  /** Enter and "clicking away" both save; only the first one counts. The new content shows at once. */
  async function handleSaveContent(itemId: string, content: ItemContent) {
    if (editingRef.current !== itemId) return;
    editingRef.current = null;
    setEditingItemId(null);
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, content } : it)));
    try {
      await callCore("moodboard.updateItemContent", { id: itemId, content });
    } catch (err) {
      showError(describeError(err));
    }
    if (activeId) await refreshItems(activeId); // on a failure this puts the old content back
  }

  function handlePointerDown(e: React.PointerEvent, item: BoardItem) {
    if (e.button !== 0) return; // middle button pans the canvas; right-click must not pick a card up
    if (editingItemId === item.id) return; // pressing inside the text box places the caret, it doesn't drag the card
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    if (!canvasRect) return;
    dragState.current = {
      itemId: item.id,
      mode: "move",
      offsetX: e.clientX - canvasRect.left - panX - item.x,
      offsetY: e.clientY - canvasRect.top - panY - item.y,
      before: { x: item.x, y: item.y, width: item.width, height: item.height },
      latest: { x: item.x, y: item.y, width: item.width, height: item.height },
    };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }

  function handleResizeStart(e: React.PointerEvent, item: BoardItem) {
    e.stopPropagation();
    if (e.button !== 0) return;
    const min = MIN_ITEM_SIZES[item.itemType] ?? MIN_ITEM_SIZES.text;
    dragState.current = {
      itemId: item.id,
      mode: "resize",
      startX: e.clientX,
      startY: e.clientY,
      startW: item.width,
      startH: item.height,
      minW: min.width,
      minH: min.height,
      before: { x: item.x, y: item.y, width: item.width, height: item.height },
      latest: { x: item.x, y: item.y, width: item.width, height: item.height },
    };
    canvasRef.current?.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (dragState.current) {
      const canvasRect = canvasRef.current?.getBoundingClientRect();
      if (!canvasRect) return;
      if (dragState.current.mode === "resize") {
        const { itemId, startX, startY, startW, startH, minW, minH } = dragState.current;
        const width = Math.max(minW, startW + (e.clientX - startX));
        const height = Math.max(minH, startH + (e.clientY - startY));
        dragState.current.latest = { ...dragState.current.latest, width, height };
        setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, width, height } : it)));
        return;
      }
      const { itemId, offsetX, offsetY } = dragState.current;
      const x = Math.max(0, e.clientX - canvasRect.left - panX - offsetX);
      const y = Math.max(0, e.clientY - canvasRect.top - panY - offsetY);
      dragState.current.latest = { ...dragState.current.latest, x, y };
      setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, x, y } : it)));
      return;
    }
    if (isPanning.current) {
      const dx = e.clientX - lastPanPos.current.x;
      const dy = e.clientY - lastPanPos.current.y;
      lastPanPos.current = { x: e.clientX, y: e.clientY };
      setPanX((px) => px + dx);
      setPanY((py) => py + dy);
    }
  }

  /** Ends a drag/resize (also when the pointer is taken away). Only a card that really moved is saved. */
  async function handlePointerUp() {
    if (dragState.current) {
      // The drag state holds the latest position itself, so letting go never depends on React having rendered the last move.
      const { itemId, before, latest } = dragState.current;
      dragState.current = null;
      const moved = latest.x !== before.x || latest.y !== before.y || latest.width !== before.width || latest.height !== before.height;
      if (moved) {
        try {
          await callCore("moodboard.updateItemPosition", { id: itemId, x: latest.x, y: latest.y, width: latest.width, height: latest.height });
        } catch (err) {
          showError(describeError(err));
          if (activeId) await refreshItems(activeId); // the card goes back to where it is really saved
        }
      }
      return;
    }
    isPanning.current = false;
  }

  function handleCanvasPointerDown(e: React.PointerEvent) {
    if (e.button === 1) {
      e.preventDefault();
      isPanning.current = true;
      lastPanPos.current = { x: e.clientX, y: e.clientY };
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    }
  }

  return (
    <div className="flex h-full">
      <div className="flex w-52 shrink-0 flex-col border-r border-hairline">
        <div className="flex items-center justify-between border-b border-hairline px-3 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Boards</h2>
          <div className="flex items-center gap-1.5">
            <ProjectPicker value={projectId} onChange={setProjectId} />
            <button
              onClick={() => setShowForm((v) => !v)}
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
              placeholder="Board name…"
              className="w-full rounded border border-hairline bg-base px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
            />
          </form>
        )}
        <div className="flex-1 overflow-y-auto">
          {boards.map((b) => (
            <div
              key={b.id}
              className={`group flex w-full items-center gap-2 px-3 py-2 ${
                b.id === activeId ? "bg-elevated" : "hover:bg-elevated/50"
              }`}
            >
              <button
                onClick={() => setActiveId(b.id)}
                className={`flex flex-1 items-center gap-2 truncate text-left text-[12px] ${
                  b.id === activeId ? "text-ink" : "text-ink-muted"
                }`}
              >
                <FontAwesomeIcon icon={faImages} className="shrink-0 text-[11px]" />
                <span className="truncate">{b.name}</span>
              </button>
              <button
                onClick={() => void handleDeleteBoard(b)}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-muted opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                title="Delete board"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {error && (
          <div role="alert" className="flex items-center gap-2 border-b border-danger/30 bg-danger/10 px-4 py-2 text-[11px] text-danger">
            <FontAwesomeIcon icon={faTriangleExclamation} className="text-[11px]" />
            {error}
          </div>
        )}
        {!activeId ? (
          <EmptyState
            icon={faImages}
            title="Moodboards"
            description="Collect color, notes, and type specimens for a project's direction - drag items freely to arrange them."
          />
        ) : (
          <>
            <div className="flex items-center gap-2 border-b border-hairline px-4 py-2.5">
              <button
                onClick={() => addItem("text", { text: "New note" })}
                className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                <FontAwesomeIcon icon={faPlus} className="text-[9px]" />
                Note
              </button>
              <button
                onClick={() => addItem("color", { hex: "#C9A227" })}
                className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                <FontAwesomeIcon icon={faPlus} className="text-[9px]" />
                Color
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink disabled:opacity-50"
              >
                <FontAwesomeIcon icon={uploading ? faRotate : faImage} className={`text-[9px] ${uploading ? "animate-spin" : ""}`} />
                {uploading ? "Uploading…" : "Image"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleImageFileSelected}
              />

              <div className="relative">
                <button
                  onClick={() => setShowFontSearch((v) => !v)}
                  className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
                >
                  <FontAwesomeIcon icon={faPlus} className="text-[9px]" />
                  Font sample
                </button>
                {showFontSearch && (
                  <div className="absolute left-0 top-full z-20 mt-1 w-64 rounded-lg border border-hairline bg-surface shadow-xl">
                    <div className="relative p-2">
                      <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-4 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted" />
                      <input
                        value={fontQuery}
                        onChange={(e) => setFontQuery(e.target.value)}
                        placeholder="Search fonts..."
                        className="w-full rounded border border-hairline bg-base px-2 pl-7 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                        autoFocus
                      />
                    </div>
                    <div className="max-h-48 overflow-y-auto border-t border-hairline">
                      {fontSearching ? (
                        <p className="px-3 py-3 text-center text-[11px] text-ink-muted">Searching…</p>
                      ) : fontSearchResults.length > 0 ? (
                        fontSearchResults.map((f) => (
                          <button
                            key={f.id}
                            onClick={() => { addItem("font_sample", { fontId: f.id, fontName: f.fileName, text: "Aa" }); setShowFontSearch(false); setFontQuery(""); }}
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] text-ink-muted hover:bg-elevated"
                          >
                            <span className="truncate">{f.fileName}</span>
                          </button>
                        ))
                      ) : fontQuery.trim() ? (
                        <p className="px-3 py-3 text-center text-[11px] text-ink-muted">No fonts found.</p>
                      ) : (
                        <p className="px-3 py-3 text-center text-[11px] text-ink-muted">Type to search fonts.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div
              ref={canvasRef}
              data-testid="canvas"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="relative flex-1 overflow-hidden bg-base"
              style={{
                backgroundImage:
                  "radial-gradient(circle, var(--color-hairline) 1px, transparent 1px)",
                backgroundSize: "20px 20px",
                backgroundPosition: `${panX}px ${panY}px`,
                cursor: isPanning.current ? "grabbing" : "grab",
              }}
            >
              <div
                style={{
                  transform: `translate(${panX}px, ${panY}px)`,
                  position: "absolute",
                  inset: 0,
                  pointerEvents: "none",
                }}
              >
                {items.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`item-${item.id}`}
                    onPointerDown={(e) => handlePointerDown(e, item)}
                    onDoubleClick={() => {
                      if (item.itemType === "text" || item.itemType === "color" || item.itemType === "font_sample") {
                        startEditing(item.id);
                      }
                    }}
                    className={`group absolute cursor-move overflow-hidden rounded-lg border bg-surface shadow-sm ${
                      item.itemType === "text" && (item.content.text?.length ?? 0) > 100
                        ? "border-warning"
                        : "border-hairline"
                    }`}
                    style={{ left: item.x, top: item.y, width: item.width, height: item.height, pointerEvents: "auto" }}
                  >
                    {item.itemType === "text" && (
                      <TextItem
                        content={item.content}
                        editing={editingItemId === item.id}
                        onSave={(content) => handleSaveContent(item.id, content)}
                      />
                    )}
                    {item.itemType === "color" && (
                      <ColorItem
                        content={item.content}
                        editing={editingItemId === item.id}
                        onSave={(content) => handleSaveContent(item.id, content)}
                      />
                    )}
                    {item.itemType === "font_sample" && (
                      <FontSampleItem
                        content={item.content}
                        editing={editingItemId === item.id}
                        onSave={(content) => handleSaveContent(item.id, content)}
                      />
                    )}
                    {item.itemType === "image" && <ImageItem content={item.content} />}
                    <button
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleDeleteItem(item.id)}
                      aria-label="Delete item"
                      className="absolute right-1 top-1 hidden h-4 w-4 items-center justify-center rounded-full bg-danger text-base group-hover:flex"
                    >
                      <FontAwesomeIcon icon={faTrash} className="text-[8px]" />
                    </button>
                    <div
                      onPointerDown={(e) => handleResizeStart(e, item)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className="absolute bottom-0 right-0 hidden h-4 w-4 cursor-nwse-resize items-center justify-center group-hover:flex"
                      title="Drag to resize"
                    >
                      <span className="block h-2 w-2 rounded-sm border-r border-b border-ink-muted" />
                    </div>
                  </div>
                ))}
                {items.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center" style={{ pointerEvents: "none" }}>
                    <p className="text-[12px] text-ink-muted">
                      Add a note, color, or font sample to get started.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
