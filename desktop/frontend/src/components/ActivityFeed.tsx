import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faFolderPlus,
  faTrash,
  faPlay,
  faCheck,
  faTriangleExclamation,
  faCircleNotch,
  faDiagramProject,
  faBookOpen,
  faLayerGroup,
  type IconDefinition,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";

interface ActivityEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

const EVENT_ICONS: Record<string, IconDefinition> = {
  "library.created": faFolderPlus,
  "library.deleted": faTrash,
  "job.started": faPlay,
  "job.completed": faCheck,
  "job.failed": faTriangleExclamation,
  "project.created": faDiagramProject,
  "project.deleted": faTrash,
  "journal.created": faBookOpen,
  "journal.deleted": faTrash,
  "collection.created": faLayerGroup,
  "collection.deleted": faTrash,
};

function describe(event: ActivityEvent): string {
  switch (event.type) {
    case "library.created":
      return `Library "${event.payload.name}" added`;
    case "library.deleted":
      return "Library removed";
    case "job.started":
      return `Job started: ${event.payload.jobType}`;
    case "job.completed":
      return `Job completed: ${event.payload.jobType}`;
    case "job.failed":
      return `Job failed: ${event.payload.jobType}`;
    case "project.created":
      return `Project "${event.payload.name}" created`;
    case "project.deleted":
      return "Project removed";
    case "journal.created":
      return `Journal entry "${event.payload.title}" started`;
    case "journal.deleted":
      return "Journal entry removed";
    case "collection.created":
      return `Collection "${event.payload.name}" created`;
    case "collection.deleted":
      return "Collection removed";
    default:
      return event.type;
  }
}

export function ActivityFeed() {
  // null = not loaded yet. (An empty list means "nothing has happened"; a failed load must not look like that.)
  const [events, setEvents] = useState<ActivityEvent[] | null>(null);
  const [loadError, setLoadError] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const result = await callCore<{ events: ActivityEvent[] }>("events.recent", { limit: 8 });
      setEvents(result.events);
      setLoadError(false);
    } catch {
      // Core not reachable: keep whatever list is showing, and say so if there is none.
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const topics = [
      "application.started", // the core may not have been ready for the first request
      "library.created",
      "library.deleted",
      "job.started",
      "job.completed",
      "job.failed",
      "project.created",
      "project.deleted",
      "journal.created",
      "journal.deleted",
      "collection.created",
      "collection.deleted",
    ];
    const unlisteners = topics.map((topic) => onCoreEvent(topic, () => refresh()));
    return () => {
      unlisteners.forEach((u) => u.then((f) => f()));
    };
  }, [refresh]);

  if (events === null) {
    return loadError ? (
      <p role="status" className="py-4 text-center text-[12px] text-ink-muted">
        Couldn't load recent activity. It will appear once the core is reachable.
      </p>
    ) : null;
  }

  if (events.length === 0) {
    return <p className="py-4 text-center text-[12px] text-ink-muted">Nothing has happened yet.</p>;
  }

  return (
    <ul className="space-y-2.5">
      {events.map((event) => (
        <li key={event.id} className="flex items-center gap-2.5 text-[12px]">
          <FontAwesomeIcon
            icon={EVENT_ICONS[event.type] ?? faCircleNotch}
            className="w-3 shrink-0 text-ink-muted"
          />
          <span className="flex-1 text-ink">{describe(event)}</span>
          <span className="shrink-0 font-mono text-[10px] text-ink-muted">
            {new Date(event.createdAt).toLocaleTimeString()}
          </span>
        </li>
      ))}
    </ul>
  );
}
