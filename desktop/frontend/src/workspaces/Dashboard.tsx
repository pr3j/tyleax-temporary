import { useCallback, useEffect, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faPlus,
  faFolderOpen,
  faTriangleExclamation,
  faRotate,
  faDiagramProject,
  faFileExport,
  faMagnifyingGlass,
  faXmark,
  faPencil,
  faTrash,
  faFont,
  faFolderTree,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useCoreConnection } from "../core/useCoreConnection";
import { useJobs } from "../core/useJobs";
import { useSelection } from "../core/SelectionContext";
import { libraryToObject, projectToObject } from "../core/objectModel";
import { openLibraryInManager, openLibraryInOrganizer } from "../core/libraryFocus";
import { StatusPill } from "../components/ui/StatusPill";
import { ActivityFeed } from "../components/ActivityFeed";

interface Library {
  id: string;
  name: string;
  rootPath: string;
  libraryType: string;
  createdAt: string;
  lastScannedAt: string | null;
}

interface Project {
  id: string;
  name: string;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

const LIBRARY_TYPES = [
  "personal",
  "purchased",
  "client",
  "google_fonts",
  "adobe_fonts",
  "archived",
  "temporary",
] as const;

export function Dashboard() {
  const { state: connection, info, errorMessage, errorSuggestion } = useCoreConnection();
  const { active: activeJobs, startJob } = useJobs();
  const { selected, select } = useSelection();

  const [libraries, setLibraries] = useState<Library[]>([]);
  const [libError, setLibError] = useState<string | null>(null);
  const [showLibForm, setShowLibForm] = useState(false);
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [libraryType, setLibraryType] = useState<(typeof LIBRARY_TYPES)[number]>("personal");
  const [submittingLib, setSubmittingLib] = useState(false);

  const [projects, setProjects] = useState<Project[]>([]);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const [exportingProjectId, setExportingProjectId] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<string | null>(null);
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [submittingProject, setSubmittingProject] = useState(false);

  // Rename / delete for libraries (the folder path itself is read-only: every
  // indexed font stores an absolute path, so a new folder means a new library).
  const [editingLibraryId, setEditingLibraryId] = useState<string | null>(null);
  const [editLibName, setEditLibName] = useState("");
  const [editLibType, setEditLibType] = useState<(typeof LIBRARY_TYPES)[number]>("personal");
  const [confirmDeleteLibId, setConfirmDeleteLibId] = useState<string | null>(null);
  const [libActionBusy, setLibActionBusy] = useState<string | null>(null);

  // Rename / edit / delete for projects.
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editProjectName, setEditProjectName] = useState("");
  const [editProjectDesc, setEditProjectDesc] = useState("");
  const [editProjectStatus, setEditProjectStatus] = useState("active");
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<string | null>(null);
  const [projectActionBusy, setProjectActionBusy] = useState<string | null>(null);

  const refreshLibraries = useCallback(async () => {
    try {
      const result = await callCore<{ libraries: Library[] }>("library.list");
      setLibraries(result.libraries);
      setLibError(null);
    } catch (err) {
      setLibError(describeError(err));
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const result = await callCore<{ projects: Project[] }>("project.list");
      setProjects(result.projects);
      setProjectError(null);
    } catch (err) {
      setProjectError(describeError(err));
    }
  }, []);

  useEffect(() => {
    refreshLibraries();
    refreshProjects();
    const unlistenCreated = onCoreEvent("library.created", () => refreshLibraries());
    const unlistenUpdated = onCoreEvent("library.updated", () => refreshLibraries());
    const unlistenDeleted = onCoreEvent("library.deleted", () => refreshLibraries());
    const unlistenProjectCreated = onCoreEvent("project.created", () => refreshProjects());
    const unlistenProjectUpdated = onCoreEvent("project.updated", () => refreshProjects());
    const unlistenProjectDeleted = onCoreEvent("project.deleted", () => refreshProjects());
    const unlistenVerified = onCoreEvent("job.completed", (data: unknown) => {
      const payload = data as { jobType?: string };
      if (payload?.jobType === "library.verify") refreshLibraries();
    });
    return () => {
      unlistenCreated.then((f) => f());
      unlistenUpdated.then((f) => f());
      unlistenDeleted.then((f) => f());
      unlistenProjectCreated.then((f) => f());
      unlistenProjectUpdated.then((f) => f());
      unlistenProjectDeleted.then((f) => f());
      unlistenVerified.then((f) => f());
    };
  }, [refreshLibraries, refreshProjects]);

  const verifyingJob = activeJobs.find((j) => j.jobType === "library.verify");

  async function handleCreateLibrary(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingLib(true);
    setLibError(null);
    try {
      await callCore("library.create", { name, rootPath, libraryType });
      setName("");
      setRootPath("");
      setLibraryType("personal");
      setShowLibForm(false);
      await refreshLibraries();
    } catch (err) {
      setLibError(describeError(err));
    } finally {
      setSubmittingLib(false);
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setSubmittingProject(true);
    setProjectError(null);
    try {
      await callCore("project.create", { name: projectName });
      setProjectName("");
      setShowProjectForm(false);
      await refreshProjects();
    } catch (err) {
      setProjectError(describeError(err));
    } finally {
      setSubmittingProject(false);
    }
  }

  async function handleExportProject(project: Project) {
    setExportingProjectId(project.id);
    setProjectError(null);
    try {
      const result = await callCore<{ path: string; counts: Record<string, number> }>("project.export", {
        id: project.id,
      });
      setExportResult(
        `Exported "${project.name}" to ${result.path} (${Object.values(result.counts).reduce((a, b) => a + b, 0)} items) - opened in your file manager.`,
      );
    } catch (err) {
      setProjectError(describeError(err));
    } finally {
      setExportingProjectId(null);
    }
  }

  const filteredProjects = projects.filter((p) =>
    p.name.toLowerCase().includes(projectSearch.trim().toLowerCase()),
  );

  function startEditLibrary(lib: Library) {
    setConfirmDeleteLibId(null);
    setEditingLibraryId(lib.id);
    setEditLibName(lib.name);
    setEditLibType((LIBRARY_TYPES as readonly string[]).includes(lib.libraryType) ? lib.libraryType as (typeof LIBRARY_TYPES)[number] : "personal");
  }

  async function handleUpdateLibrary(id: string) {
    const name = editLibName.trim();
    if (!name) {
      setLibError("A library needs a name.");
      return;
    }
    setLibActionBusy(id);
    setLibError(null);
    try {
      await callCore("library.update", { id, name, libraryType: editLibType });
      setEditingLibraryId(null);
      await refreshLibraries();
    } catch (err) {
      // Reconcile first: the write may have committed before the failure
      // (e.g. a lost event broadcast), so the list could be stale. The
      // refresh clears errors itself, so the message goes last to survive.
      await refreshLibraries();
      setLibError(describeError(err));
    } finally {
      setLibActionBusy(null);
    }
  }

  async function handleDeleteLibrary(id: string) {
    setLibActionBusy(id);
    setLibError(null);
    try {
      await callCore("library.delete", { id });
      setConfirmDeleteLibId(null);
      await refreshLibraries();
    } catch (err) {
      await refreshLibraries();
      setLibError(describeError(err));
    } finally {
      setLibActionBusy(null);
    }
  }

  function startEditProject(project: Project) {
    setConfirmDeleteProjectId(null);
    setEditingProjectId(project.id);
    setEditProjectName(project.name);
    setEditProjectDesc(project.description ?? "");
    setEditProjectStatus(project.status);
  }

  async function handleUpdateProject(id: string) {
    const name = editProjectName.trim();
    if (!name) {
      setProjectError("A project needs a name.");
      return;
    }
    setProjectActionBusy(id);
    setProjectError(null);
    try {
      await callCore("project.update", {
        id,
        name,
        description: editProjectDesc,
        status: editProjectStatus,
      });
      setEditingProjectId(null);
      await refreshProjects();
    } catch (err) {
      await refreshProjects();
      setProjectError(describeError(err));
    } finally {
      setProjectActionBusy(null);
    }
  }

  async function handleDeleteProject(id: string) {
    setProjectActionBusy(id);
    setProjectError(null);
    try {
      await callCore("project.delete", { id });
      setConfirmDeleteProjectId(null);
      await refreshProjects();
    } catch (err) {
      await refreshProjects();
      setProjectError(describeError(err));
    } finally {
      setProjectActionBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-lg font-semibold text-ink">Dashboard</h1>
        <p className="mt-1 text-[13px] text-ink-muted">
          Your libraries and projects. Click one to see it in the Inspector.
        </p>
      </header>

      {/* Core engine status card */}
      <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-ink">Core Engine</h2>
          <StatusPill state={connection} />
        </div>

        {connection === "error" && errorMessage && (
          <div className="mb-3 flex gap-2 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-ink">
            <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0 text-danger" />
            <div>
              <p className="font-medium">{errorMessage}</p>
              {errorSuggestion && <p className="mt-0.5 text-ink-muted">{errorSuggestion}</p>}
            </div>
          </div>
        )}

        {info && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 font-mono text-[12px] text-ink-muted sm:grid-cols-3">
            <Stat label="core" value={info.coreVersion} />
            <Stat label="python" value={info.pythonVersion} />
            <Stat label="platform" value={info.platform} />
            <Stat label="schema" value={`v${info.schemaVersion}`} />
            <Stat label="memory" value={info.memoryMb != null ? `${info.memoryMb} MB` : "-"} />
            <Stat label="uptime" value={`${info.uptimeSeconds}s`} />
          </dl>
        )}
      </section>

      {/* Projects card */}
      <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-ink">Projects</h2>
          <button
            onClick={() => setShowProjectForm((v) => !v)}
            className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[12px] font-medium text-base transition hover:bg-accent-soft"
          >
            <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
            New project
          </button>
        </div>

        {projectError && (
          <div className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {projectError}
          </div>
        )}

        {showProjectForm && (
          <form onSubmit={handleCreateProject} className="mb-4 flex gap-2 rounded-md bg-elevated p-3.5">
            <input
              required
              autoFocus
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="Rebrand 2026"
              className="flex-1 rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={submittingProject}
              className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
            >
              {submittingProject ? "Adding…" : "Add"}
            </button>
          </form>
        )}

        {exportResult && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-success/30 bg-success/10 p-2.5 text-[11px] text-success">
            <span>{exportResult}</span>
            <button onClick={() => setExportResult(null)} className="shrink-0 text-success/70 hover:text-success">
              <FontAwesomeIcon icon={faXmark} className="text-[10px]" />
            </button>
          </div>
        )}

        {projects.length > 0 && (
          <div className="relative mb-3">
            <FontAwesomeIcon
              icon={faMagnifyingGlass}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] text-ink-muted"
            />
            <input
              value={projectSearch}
              onChange={(e) => setProjectSearch(e.target.value)}
              placeholder="Find a project…"
              className="w-full rounded border border-hairline bg-base py-1.5 pl-7 pr-2 text-[12px] text-ink outline-none placeholder:text-ink-muted/50 focus:border-accent"
            />
          </div>
        )}

        {projects.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-ink-muted">
            No projects yet. Projects tie together Comparison Studio, Moodboards, and Brand Systems
            - and every project can be exported anytime as its own folder.
          </p>
        ) : filteredProjects.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-ink-muted">
            No projects match "{projectSearch}".
          </p>
        ) : (
          <ul className="divide-y divide-hairline">
            {filteredProjects.map((project) => (
              <li key={project.id} className="group">
                {editingProjectId === project.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleUpdateProject(project.id);
                    }}
                    className="space-y-2 rounded-md bg-elevated p-3"
                  >
                    <input
                      autoFocus
                      value={editProjectName}
                      onChange={(e) => setEditProjectName(e.target.value)}
                      placeholder="Project name"
                      aria-label="Project name"
                      className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                    />
                    <input
                      value={editProjectDesc}
                      onChange={(e) => setEditProjectDesc(e.target.value)}
                      placeholder="Description (optional)"
                      aria-label="Project description"
                      className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={editProjectStatus}
                        onChange={(e) => setEditProjectStatus(e.target.value)}
                        aria-label="Project status"
                        className="rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
                      >
                        {(["active", "archived", "completed"] as const).map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingProjectId(null)}
                          className="rounded-md px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={projectActionBusy === project.id}
                          className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
                        >
                          {projectActionBusy === project.id ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                  </form>
                ) : confirmDeleteProjectId === project.id ? (
                  <div className="flex items-center gap-2 rounded-md bg-danger/10 px-2 py-2.5 text-[12px]">
                    <span className="min-w-0 flex-1 truncate text-ink">
                      Delete "{project.name}"? Its comparisons, moodboards and links go with it.
                    </span>
                    <button
                      onClick={() => setConfirmDeleteProjectId(null)}
                      className="shrink-0 rounded-md px-2.5 py-1 text-ink-muted hover:text-ink"
                    >
                      Keep
                    </button>
                    <button
                      onClick={() => void handleDeleteProject(project.id)}
                      disabled={projectActionBusy === project.id}
                      className="shrink-0 rounded-md bg-danger px-2.5 py-1 font-medium text-base disabled:opacity-50"
                    >
                      {projectActionBusy === project.id ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                ) : (
                <div className="flex items-center gap-1">
                <button
                  onClick={() => select(projectToObject(project))}
                  className={`flex w-full min-w-0 flex-1 items-center gap-3 rounded-md px-1.5 py-2.5 text-left transition-colors ${
                    selected?.id === project.id ? "bg-elevated" : "hover:bg-elevated/50"
                  }`}
                >
                  <FontAwesomeIcon icon={faDiagramProject} className="text-ink-muted" />
                  <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                    {project.name}
                  </span>
                  <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-muted">
                    {project.status}
                  </span>
                </button>
                <button
                  onClick={() => startEditProject(project)}
                  title={`Rename or edit ${project.name}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-accent hover:text-accent group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faPencil} className="text-[10px]" />
                </button>
                <button
                  onClick={() => setConfirmDeleteProjectId(project.id)}
                  title={`Delete ${project.name}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-danger hover:text-danger group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                </button>
                <button
                  onClick={() => handleExportProject(project)}
                  disabled={exportingProjectId === project.id}
                  title="Export everything this project owns into its own folder, opened in your file manager"
                  className="mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-accent hover:text-accent group-hover:opacity-100 disabled:opacity-40"
                >
                  <FontAwesomeIcon
                    icon={exportingProjectId === project.id ? faRotate : faFileExport}
                    className={`text-[10px] ${exportingProjectId === project.id ? "animate-spin" : ""}`}
                  />
                </button>
                </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Libraries card */}
      <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-ink">Libraries</h2>
          <div className="flex gap-2">
            <button
              onClick={() => startJob("library.verify").catch((err) => setLibError(describeError(err)))}
              disabled={!!verifyingJob || libraries.length === 0}
              title="Check that every registered library's folder still exists"
              className="flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1.5 text-[12px] font-medium text-ink-muted transition hover:text-ink disabled:opacity-40"
            >
              <FontAwesomeIcon
                icon={faRotate}
                className={`text-[10px] ${verifyingJob ? "animate-spin" : ""}`}
              />
              {verifyingJob ? "Verifying…" : "Verify libraries"}
            </button>
            <button
              onClick={() => setShowLibForm((v) => !v)}
              className="flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[12px] font-medium text-base transition hover:bg-accent-soft"
            >
              <FontAwesomeIcon icon={faPlus} className="text-[10px]" />
              Add library
            </button>
          </div>
        </div>

        {libError && (
          <div className="mb-3 rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
            {libError}
          </div>
        )}

        {verifyingJob && (
          <div className="mb-3 h-1 w-full overflow-hidden rounded-full bg-elevated">
            <div
              className="h-full bg-accent transition-all"
              style={{
                width: verifyingJob.total
                  ? `${(verifyingJob.progress / verifyingJob.total) * 100}%`
                  : "20%",
              }}
            />
          </div>
        )}

        {showLibForm && (
          <form onSubmit={handleCreateLibrary} className="mb-4 space-y-2.5 rounded-md bg-elevated p-3.5">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My Type Library"
                className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">Root path</label>
              <input
                required
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="/Users/you/Fonts"
                className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-ink-muted">Type</label>
              <select
                value={libraryType}
                onChange={(e) => setLibraryType(e.target.value as typeof libraryType)}
                className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
              >
                {LIBRARY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace("_", " ")}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowLibForm(false)}
                className="rounded-md px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingLib}
                className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
              >
                {submittingLib ? "Adding…" : "Add"}
              </button>
            </div>
          </form>
        )}

        {libraries.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-ink-muted">
            No libraries registered yet. Adding a library registers a name and a folder path; scan it
            from the Font Manager to index the fonts inside.
          </p>
        ) : (
          <ul className="divide-y divide-hairline">
            {libraries.map((lib) => (
              <li key={lib.id} className="group">
                {editingLibraryId === lib.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleUpdateLibrary(lib.id);
                    }}
                    className="space-y-2 rounded-md bg-elevated p-3"
                  >
                    <input
                      autoFocus
                      value={editLibName}
                      onChange={(e) => setEditLibName(e.target.value)}
                      placeholder="Library name"
                      aria-label="Library name"
                      className="w-full rounded border border-hairline bg-base px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={editLibType}
                        onChange={(e) => setEditLibType(e.target.value as typeof editLibType)}
                        aria-label="Library type"
                        className="rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
                      >
                        {LIBRARY_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t.replace("_", " ")}
                          </option>
                        ))}
                      </select>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingLibraryId(null)}
                          className="rounded-md px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={libActionBusy === lib.id}
                          className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
                        >
                          {libActionBusy === lib.id ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                    <p className="font-mono text-[10.5px] text-ink-muted">Folder: {lib.rootPath} (a new folder means a new library)</p>
                  </form>
                ) : confirmDeleteLibId === lib.id ? (
                  <div className="flex items-center gap-2 rounded-md bg-danger/10 px-2 py-2.5 text-[12px]">
                    <span className="min-w-0 flex-1 truncate text-ink">
                      Delete "{lib.name}"? Only the catalog entry goes - your font files stay on disk.
                    </span>
                    <button
                      onClick={() => setConfirmDeleteLibId(null)}
                      className="shrink-0 rounded-md px-2.5 py-1 text-ink-muted hover:text-ink"
                    >
                      Keep
                    </button>
                    <button
                      onClick={() => void handleDeleteLibrary(lib.id)}
                      disabled={libActionBusy === lib.id}
                      className="shrink-0 rounded-md bg-danger px-2.5 py-1 font-medium text-base disabled:opacity-50"
                    >
                      {libActionBusy === lib.id ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                ) : (
                <div className="flex items-center gap-1">
                <button
                  onClick={() => select(libraryToObject(lib))}
                  className={`flex w-full min-w-0 flex-1 items-center gap-3 rounded-md px-1.5 py-2.5 text-left transition-colors ${
                    selected?.id === lib.id ? "bg-elevated" : "hover:bg-elevated/50"
                  }`}
                >
                  <FontAwesomeIcon icon={faFolderOpen} className="text-ink-muted" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-medium text-ink">{lib.name}</p>
                    <p className="truncate font-mono text-[11px] text-ink-muted">{lib.rootPath}</p>
                  </div>
                  <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-muted">
                    {lib.libraryType.replace("_", " ")}
                  </span>
                </button>
                <button
                  onClick={() => openLibraryInManager(lib.id)}
                  title={`Show ${lib.name} in the Font Manager`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-accent hover:text-accent group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faFont} className="text-[10px]" />
                </button>
                <button
                  onClick={() => openLibraryInOrganizer(lib.id)}
                  title={`Organize ${lib.name} in the Font Organizer`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-accent hover:text-accent group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faFolderTree} className="text-[10px]" />
                </button>
                <button
                  onClick={() => startEditLibrary(lib)}
                  title={`Rename ${lib.name}`}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-accent hover:text-accent group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faPencil} className="text-[10px]" />
                </button>
                <button
                  onClick={() => setConfirmDeleteLibId(lib.id)}
                  title={`Delete ${lib.name}`}
                  className="mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-hairline text-ink-muted opacity-0 transition hover:border-danger hover:text-danger group-hover:opacity-100"
                >
                  <FontAwesomeIcon icon={faTrash} className="text-[10px]" />
                </button>
                </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Activity card */}
      <section className="rounded-lg border border-hairline bg-surface p-5">
        <h2 className="mb-3 text-[13px] font-semibold text-ink">Recent activity</h2>
        <ActivityFeed />
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt>{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}
