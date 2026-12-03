/**
 * Cross-workspace navigation for libraries.
 *
 * Workspaces stay mounted (hidden with CSS, never unmounted), so one
 * workspace cannot just set another's local state. Instead, showing a
 * library in the Font Manager is two DOM events:
 *
 *   1. `tyleax:open-workspace` ({ workspace: "manager" }) - App.tsx listens
 *      and switches the visible workspace.
 *   2. `tyleax:focus-library` ({ libraryId }) - FontManager listens and
 *      filters its list to that library.
 *
 * Both carry their payload on `detail` and are plain window events, so no
 * core RPC or settings write is involved - this is purely "look at this".
 */

export const OPEN_WORKSPACE_EVENT = "tyleax:open-workspace";
export const FOCUS_LIBRARY_EVENT = "tyleax:focus-library";
export const FOCUS_LIBRARY_ORGANIZER_EVENT = "tyleax:focus-library-organizer";

export function openWorkspace(workspace: string) {
  window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE_EVENT, { detail: { workspace } }));
}

/** Switches to the Font Manager and filters it to one library. */
export function openLibraryInManager(libraryId: string) {
  openWorkspace("manager");
  // The workspace switch is a React state update; let it land first so the
  // (still-mounted) Font Manager is listening when the focus event fires.
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(FOCUS_LIBRARY_EVENT, { detail: { libraryId } }));
  }, 0);
}

export function onFocusLibrary(listener: (libraryId: string) => void): () => void {
  const handler = (e: Event) => {
    const id = (e as CustomEvent<{ libraryId?: string }>).detail?.libraryId;
    if (id) listener(id);
  };
  window.addEventListener(FOCUS_LIBRARY_EVENT, handler);
  return () => window.removeEventListener(FOCUS_LIBRARY_EVENT, handler);
}

/** Switches to the Font Organizer with one library selected. */
export function openLibraryInOrganizer(libraryId: string) {
  openWorkspace("organizer");
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(FOCUS_LIBRARY_ORGANIZER_EVENT, { detail: { libraryId } }));
  }, 0);
}

export function onFocusLibraryOrganizer(listener: (libraryId: string) => void): () => void {
  const handler = (e: Event) => {
    const id = (e as CustomEvent<{ libraryId?: string }>).detail?.libraryId;
    if (id) listener(id);
  };
  window.addEventListener(FOCUS_LIBRARY_ORGANIZER_EVENT, handler);
  return () => window.removeEventListener(FOCUS_LIBRARY_ORGANIZER_EVENT, handler);
}

export function onOpenWorkspace(listener: (workspace: string) => void): () => void {
  const handler = (e: Event) => {
    const id = (e as CustomEvent<{ workspace?: string }>).detail?.workspace;
    if (id) listener(id);
  };
  window.addEventListener(OPEN_WORKSPACE_EVENT, handler);
  return () => window.removeEventListener(OPEN_WORKSPACE_EVENT, handler);
}
