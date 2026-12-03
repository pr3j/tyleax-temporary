import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faCheck,
  faListCheck,
  faMagnifyingGlass,
  faPlus,
  faStickyNote,
  faTrash,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";

interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: string;
}

interface NoteItem {
  id: string;
  text: string;
  createdAt: string;
}

const TODOS_KEY = "tyleax.sidebar.todos";
const NOTES_KEY = "tyleax.sidebar.notes";

function loadTodos(): TodoItem[] {
  try {
    return JSON.parse(localStorage.getItem(TODOS_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveTodos(todos: TodoItem[]) {
  localStorage.setItem(TODOS_KEY, JSON.stringify(todos));
}

function loadNotes(): NoteItem[] {
  try {
    return JSON.parse(localStorage.getItem(NOTES_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveNotes(notes: NoteItem[]) {
  localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * TODO and NOTES share the sidebar's fixed tool box: an 18px title row, a
 * 24px search row (swapped for the add field while adding), and a 48px
 * list that always shows exactly two rows and scrolls internally. The box
 * height lives in index.css (.side-tool) so all three tools stay equal
 * and none of them can grow and push the others out of the window.
 */

export function TodoSection() {
  const [todos, setTodos] = useState<TodoItem[]>(loadTodos);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => saveTodos(todos), [todos]);

  const filtered = todos.filter((t) => t.text.toLowerCase().includes(query.toLowerCase()));
  const open = todos.filter((t) => !t.done).length;

  const addTodo = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    setTodos((prev) => [...prev, { id: newId(), text, done: false, createdAt: new Date().toISOString() }]);
    setDraft("");
  }, [draft]);

  const toggleTodo = useCallback((id: string) => {
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  }, []);

  const deleteTodo = useCallback((id: string) => {
    setTodos((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return (
    <section className="side-tool" aria-label="Todos">
      <div className="side-tool-title">
        <FontAwesomeIcon icon={faListCheck} className="text-[10px] text-ink-muted" />
        <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">TODO</span>
        <span className="text-[9px] text-ink-muted/60">{open}</span>
        <button
          onClick={() => {
            setAdding((v) => !v);
            setDraft("");
            setQuery("");
          }}
          title={adding ? "Cancel" : "Add todo"}
          className="ml-auto flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-accent"
        >
          <FontAwesomeIcon icon={adding ? faXmark : faPlus} className="text-[9px]" />
        </button>
      </div>

      {adding ? (
        <div className="side-tool-search">
          <FontAwesomeIcon
            icon={faPlus}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[8px] text-ink-muted/60"
          />
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addTodo();
              if (e.key === "Escape") setAdding(false);
            }}
            placeholder="New todo, Enter to add"
            className="side-tool-input"
          />
        </div>
      ) : (
        <div className="side-tool-search">
          <FontAwesomeIcon
            icon={faMagnifyingGlass}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[8px] text-ink-muted/60"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search todos..."
            className="side-tool-input"
          />
        </div>
      )}

      <div className="side-tool-list">
        {filtered.length === 0 ? (
          <p className="px-1.5 text-[9px] leading-6 text-ink-muted/60">
            {todos.length === 0 ? "No todos yet." : "Nothing matches."}
          </p>
        ) : (
          filtered.map((todo) => (
            <div
              key={todo.id}
              className="side-tool-row group hover:bg-elevated/60"
            >
              <button
                onClick={() => toggleTodo(todo.id)}
                title={todo.done ? "Mark as not done" : "Mark as done"}
                className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                  todo.done ? "border-accent bg-accent/20 text-accent" : "border-hairline text-transparent"
                }`}
              >
                {todo.done && <FontAwesomeIcon icon={faCheck} className="text-[7px]" />}
              </button>
              <span
                className={`min-w-0 flex-1 truncate text-[9.5px] ${
                  todo.done ? "text-ink-muted line-through" : "text-ink"
                }`}
                title={todo.text}
              >
                {todo.text}
              </span>
              <button
                onClick={() => deleteTodo(todo.id)}
                title="Delete todo"
                className="hidden shrink-0 text-ink-muted/60 hover:text-danger group-hover:block"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[7px]" />
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

export function NotesSection() {
  const [notes, setNotes] = useState<NoteItem[]>(loadNotes);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => saveNotes(notes), [notes]);

  const filtered = notes.filter((n) => n.text.toLowerCase().includes(query.toLowerCase()));

  const addNote = useCallback(() => {
    const text = draft.trim();
    if (!text) return;
    setNotes((prev) => [...prev, { id: newId(), text, createdAt: new Date().toISOString() }]);
    setDraft("");
  }, [draft]);

  const deleteNote = useCallback((id: string) => {
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }, []);

  return (
    <section className="side-tool" aria-label="Notes">
      <div className="side-tool-title">
        <FontAwesomeIcon icon={faStickyNote} className="text-[10px] text-ink-muted" />
        <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">NOTES</span>
        <span className="text-[9px] text-ink-muted/60">{notes.length}</span>
        <button
          onClick={() => {
            setAdding((v) => !v);
            setDraft("");
            setQuery("");
          }}
          title={adding ? "Cancel" : "Add note"}
          className="ml-auto flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:bg-elevated hover:text-accent"
        >
          <FontAwesomeIcon icon={adding ? faXmark : faPlus} className="text-[9px]" />
        </button>
      </div>

      {adding ? (
        <div className="side-tool-search">
          <FontAwesomeIcon
            icon={faPlus}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[8px] text-ink-muted/60"
          />
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addNote();
              if (e.key === "Escape") setAdding(false);
            }}
            placeholder="New note, Enter to add"
            className="side-tool-input"
          />
        </div>
      ) : (
        <div className="side-tool-search">
          <FontAwesomeIcon
            icon={faMagnifyingGlass}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[8px] text-ink-muted/60"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notes..."
            className="side-tool-input"
          />
        </div>
      )}

      <div className="side-tool-list">
        {filtered.length === 0 ? (
          <p className="px-1.5 text-[9px] leading-6 text-ink-muted/60">
            {notes.length === 0 ? "No notes yet." : "Nothing matches."}
          </p>
        ) : (
          filtered.map((note) => (
            <div key={note.id} className="side-tool-row group hover:bg-elevated/60">
              <span className="min-w-0 flex-1 truncate text-[9.5px] text-ink" title={note.text}>
                {note.text}
              </span>
              <button
                onClick={() => deleteNote(note.id)}
                title="Delete note"
                className="hidden shrink-0 text-ink-muted/60 hover:text-danger group-hover:block"
              >
                <FontAwesomeIcon icon={faTrash} className="text-[7px]" />
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
