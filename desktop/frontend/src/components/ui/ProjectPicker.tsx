import { useEffect, useState } from "react";
import { faDiagramProject } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { callCore } from "../../core/client";

interface ProjectOption {
  id: string;
  name: string;
}

/**
 * Compact project selector used by the design workspaces' create forms.
 * Choosing a project ties the new record to it, so project exports can
 * gather everything that project owns. "No project" leaves the record
 * unassigned.
 */
export function ProjectPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (projectId: string) => void;
}) {
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    callCore<{ projects: ProjectOption[] }>("project.list")
      .then((r) => {
        if (alive) setProjects(r.projects);
      })
      .catch(() => {
        /* optional extra: with no list the picker just offers "No project" */
      });
    return () => {
      alive = false;
    };
  }, []);

  const current = projects.find((p) => p.id === value);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded border border-hairline bg-base px-2 py-1.5 text-[11px] transition ${
          current ? "text-ink" : "text-ink-muted hover:text-ink"
        }`}
        title="Attach to a project - exports gather everything a project owns"
      >
        <FontAwesomeIcon icon={faDiagramProject} className="text-[9px]" />
        <span className="max-w-28 truncate">{current ? current.name : "Project"}</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-20 mt-1 max-h-56 w-52 overflow-y-auto rounded-lg border border-hairline bg-surface shadow-xl">
            <button
              onClick={() => {
                onChange("");
                setOpen(false);
              }}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] hover:bg-elevated ${
                !value ? "text-accent" : "text-ink-muted"
              }`}
            >
              No project
            </button>
            {projects.map((project) => (
              <button
                key={project.id}
                onClick={() => {
                  onChange(project.id);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 truncate px-3 py-1.5 text-left text-[11px] hover:bg-elevated ${
                  value === project.id ? "text-accent" : "text-ink"
                }`}
              >
                <FontAwesomeIcon icon={faDiagramProject} className="shrink-0 text-[9px] text-ink-muted" />
                <span className="truncate">{project.name}</span>
              </button>
            ))}
            {projects.length === 0 && (
              <p className="px-3 py-2 text-[10px] text-ink-muted">No projects yet - create one on the Dashboard.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
