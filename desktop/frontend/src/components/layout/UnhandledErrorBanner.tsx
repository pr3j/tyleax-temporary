import { useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faTriangleExclamation, faXmark } from "@fortawesome/free-solid-svg-icons";
import { describeError } from "../../core/describeError";

interface Problem {
  id: number;
  message: string;
  count: number;
}

const MAX_SHOWN = 3;
const AUTO_DISMISS_MS = 15000;

/**
 * Safety net for the whole app: if a request to the core fails and nothing on that screen handled it, the person
 * still sees what went wrong instead of a button that silently does nothing. Screens are meant to show their own,
 * more specific messages - this only catches what slips through. Identical repeats are counted, not stacked.
 */
export function UnhandledErrorBanner() {
  const [problems, setProblems] = useState<Problem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  function dismiss(id: number) {
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    timers.current.delete(id);
    setProblems((list) => list.filter((p) => p.id !== id));
  }

  useEffect(() => {
    function onRejection(event: Event) {
      const reason = (event as PromiseRejectionEvent).reason;
      if (reason instanceof DOMException && reason.name === "AbortError") return; // a deliberate cancel, not a failure
      const message = describeError(reason);
      setProblems((list) => {
        const same = list.find((p) => p.message === message);
        if (same) return list.map((p) => (p === same ? { ...p, count: p.count + 1 } : p));
        const id = nextId.current++;
        timers.current.set(id, setTimeout(() => dismiss(id), AUTO_DISMISS_MS));
        return [...list, { id, message, count: 1 }].slice(-MAX_SHOWN);
      });
    }
    window.addEventListener("unhandledrejection", onRejection);
    const pending = timers.current;
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      pending.forEach((t) => clearTimeout(t));
      pending.clear();
    };
  }, []);

  if (problems.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-[60] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {problems.map((p) => (
        <div
          key={p.id}
          role="alert"
          className="pointer-events-auto flex items-start gap-2 rounded-lg border border-danger/40 bg-surface p-3 text-[12px] text-ink shadow-lg"
        >
          <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 text-[11px] text-danger" />
          <p className="min-w-0 flex-1 break-words">
            <span className="font-medium">Something didn’t work.</span> {p.message}
            {p.count > 1 && <span className="ml-1 text-ink-muted">(×{p.count})</span>}
          </p>
          <button type="button" onClick={() => dismiss(p.id)} aria-label="Dismiss" className="text-ink-muted hover:text-ink">
            <FontAwesomeIcon icon={faXmark} className="text-[11px]" />
          </button>
        </div>
      ))}
    </div>
  );
}
