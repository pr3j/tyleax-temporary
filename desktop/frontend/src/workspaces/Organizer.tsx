import { useCallback, useEffect, useRef, useState } from "react";
import type { IconDefinition } from "@fortawesome/fontawesome-svg-core";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faFolderTree,
  faFolder,
  faFolderOpen,
  faTriangleExclamation,
  faCheck,
  faCopy,
  faRotate,
  faChevronDown,
  faChevronRight,
  faTrash,
  faArrowsUpDownLeftRight,
  faScaleBalanced,
  faFileArrowUp,
  faFont,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { onFocusLibraryOrganizer, openLibraryInManager } from "../core/libraryFocus";
import { describeError } from "../core/describeError";
import { EmptyState } from "../components/ui/EmptyState";
import { Toggle } from "../components/ui/Toggle";
import { Curate } from "./Curate";

interface Library {
  id: string;
  name: string;
  rootPath?: string;
}

interface AnalysisReport {
  totalFamilies: number;
  totalFiles: number;
  variableFonts: number;
  staticFonts: number;
  fontsWithIncompleteMetadata: number;
  largestFamilies: { name: string; fileCount: number }[];
  averageFamilySize: number;
}

interface DuplicateFont {
  id: string;
  filePath: string;
  fileName: string;
}
interface DuplicateGroup {
  reason: string;
  fonts: DuplicateFont[];
}

interface ProposedMove {
  fontId: string;
  from: string;
  to: string;
  alreadyOrganized: boolean;
}
interface DuplicateMove {
  fontId: string;
  from: string;
  to: string;
  kind: string;
  hash: string;
  /** Where the copy that STAYS ends up. */
  keeper?: string;
}
interface SetAsideMove {
  fontId: string | null;
  from: string;
  to: string;
  kind: string;
}
/** A move that carries no font row: sidecar files riding with their family,
 * OS junk and leftover files going to the review folder. */
interface PlainMove {
  from: string;
  to: string;
}
interface PlanWarning {
  code: string;
  message: string;
}
interface LayoutEntry {
  path: string;
  fonts: number;
}
interface LicenseMove {
  fontId: string;
  licensePath: string;
  from: string;
  to: string;
  copy: boolean;
}
interface Conversion {
  fontId: string;
  source: string;
  sourceFormat: string;
  targetFormat: string;
  output: string;
  outputExists: boolean;
}

type AlphabetMode = "auto" | "always" | "never";
interface StructureOptions {
  language: boolean;
  category: boolean;
  /** A-Z letter folders between Category and Family. */
  alphabet: AlphabetMode;
  family: boolean;
  weight: boolean;
  format: boolean;
}
interface DuplicateOptions {
  enabled: boolean;
  includeMetadata: boolean;
}
interface ConversionOptions {
  enabled: boolean;
  formats: string[];
}
/** What happens to families the person has NOT decided by hand in "Curate by hand".
 * automatic = the engine organizes them (hybrid); manual = they stay exactly where they are.
 * Families decided by hand are always filed where the person put them, in either mode. */
type OrganizeMode = "automatic" | "manual";

interface OrganizerOptions {
  /** Not the plan's own "mode" key (that marks the plan type) - this lives inside options. */
  mode: OrganizeMode;
  structure: StructureOptions;
  /** Where everything that would otherwise be discarded goes. Nothing is ever deleted. */
  reviewFolder: string;
  duplicates: DuplicateOptions;
  unreadable: boolean;
  licenses: boolean;
  conversion: ConversionOptions;
  cleanupEmptyDirs: boolean;
}

const DEFAULT_OPTIONS: OrganizerOptions = {
  mode: "automatic",
  structure: { language: true, category: true, alphabet: "auto", family: true, weight: false, format: false },
  reviewFolder: "",
  duplicates: { enabled: true, includeMetadata: false },
  unreadable: true,
  licenses: true,
  conversion: { enabled: false, formats: ["woff2"] },
  cleanupEmptyDirs: true,
};

const CONVERSION_FORMATS = ["ttf", "otf", "woff", "woff2"];

interface FullPlan {
  libraryId: string;
  mode: "full";
  totalFonts: number;
  /**
   * The plan's id on disk. Apply sends THIS, not the plan itself: a real
   * library's plan is tens of megabytes of JSON, and pushing that through
   * the core's stdout pipe crashed the engine on the first big run.
   */
  planId: string;
  /**
   * Full count per series. When a plan is huge, the *Moves / layout lists
   * below are only a preview sample (up to a few hundred rows); `totals`
   * always has the real numbers.
   */
  totals?: Record<string, number>;
  proposedMoves: ProposedMove[];
  duplicateMoves: DuplicateMove[];
  duplicateTarget: string | null;
  root: string;
  reviewFolder: string | null;
  conflictMoves: SetAsideMove[];
  unreadableMoves: SetAsideMove[];
  /** Non-font files moving next to their (single) family. */
  sidecarMoves?: PlainMove[];
  /** OS junk (.DS_Store, Thumbs.db) going to the review folder. */
  systemFileMoves?: PlainMove[];
  /** Files whose folder emptied of fonts, going to the review folder. */
  otherFileMoves?: PlainMove[];
  unplaced: { from: string; to: string; reason: string }[];
  notIndexed: number;
  licensesLeftInPlace: string[];
  warnings: PlanWarning[];
  layout: LayoutEntry[];
  summary: { families: number; alphabetFolders: string[] };
  /** Output name for the organize mode (the plan's own "mode" is the plan TYPE). */
  organizeMode?: OrganizeMode;
  curation?: { byHand: number; decided: number; uncertain: number; undecided: number; leftInPlace: number };
  licenseMoves: LicenseMove[];
  conversions: Conversion[];
  emptyDirs: string[];
  options: {
    structure: StructureOptions;
    reviewFolder: string;
    duplicates: { enabled: boolean; includeMetadata: boolean };
    unreadable: boolean;
    licenses: boolean;
    conversion: { enabled: boolean; formats: string[] };
    cleanupEmptyDirs: boolean;
  };
}

interface ApplyResult {
  moved: number;
  skipped: { from: string; to: string; reason: string }[];
  duplicatesMoved: DuplicateMove[];
  conflictsMoved?: SetAsideMove[];
  unreadableMoved?: SetAsideMove[];
  sidecarsMoved?: PlainMove[];
  systemFilesMoved?: PlainMove[];
  otherFilesMoved?: PlainMove[];
  /** Full count per series - the lists above are trimmed samples on a big run. */
  totals?: Record<string, number>;
  reviewFolder?: string | null;
  licensesMoved: LicenseMove[];
  conversions: Conversion[];
  conversionsFailed: { output: string; reason: string }[];
  emptyDirsRemoved: string[];
  /** True when the person stopped the job part-way; everything counted above did happen. */
  cancelled?: boolean;
  totalSteps?: number;
  completedSteps?: number;
}

/** The background job that is applying a plan. Applying runs as a job so a big
 * plan (format conversion is ~1 s per font) never freezes the app, and so it can
 * show progress and be cancelled. */
interface ApplyJob {
  id: string;
  progress: number;
  total: number;
  message: string;
}

interface JobSnapshot {
  id: string;
  jobType: string;
  status: "queued" | "running" | "complete" | "failed" | "cancelled";
  progress: number;
  total: number | null;
  message: string | null;
  result: unknown;
}

/** Full count of a plan/apply series: `totals` when the wire carried only a
 * sample of the list (a real library has tens of thousands of moves). */
function seriesCount(totals: Record<string, number> | undefined, list: unknown[] | undefined, key: string): number {
  return totals?.[key] ?? list?.length ?? 0;
}

/** "2 structure moves, 1 duplicate, …" - built as one string (JSX line breaks swallow the spaces after commas). */
function summarizeResult(r: ApplyResult): string {
  const count = (key: string, list: unknown[] | undefined) => seriesCount(r.totals, list, key);
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const setAside =
    count("conflictsMoved", r.conflictsMoved) +
    count("unreadableMoved", r.unreadableMoved) +
    count("systemFilesMoved", r.systemFilesMoved) +
    count("otherFilesMoved", r.otherFilesMoved);
  const parts = [
    plural(r.moved, "structure move"),
    plural(count("duplicatesMoved", r.duplicatesMoved), "duplicate"),
    `${plural(setAside, "other file")} set aside`,
  ];
  const sidecars = count("sidecarsMoved", r.sidecarsMoved);
  if (sidecars > 0) parts.push(plural(sidecars, "file moved with its family", "files moved with their family"));
  parts.push(
    plural(count("licensesMoved", r.licensesMoved), "license"),
    plural(count("conversions", r.conversions), "conversion"),
    `${plural(count("emptyDirsRemoved", r.emptyDirsRemoved), "empty folder")} removed`,
  );
  return parts.join(", ") + ".";
}

/** A starting point for the review folder: a sibling of the library, so it is outside it. */
function reviewFolderSuggestion(library: { name: string; rootPath?: string } | undefined): string {
  const root = library?.rootPath?.replace(/[\\/]+$/, "");
  if (!root) return "e.g. D:\\Fonts - Review";
  const separator = root.includes("\\") ? "\\" : "/";
  const cut = root.lastIndexOf(separator);
  const parent = cut > 0 ? root.slice(0, cut) : root;
  return `${parent}${separator}${library?.name ?? "Fonts"} - Review`;
}

/** A made-up path in the layout the current options produce, so the choices make sense at a glance. */
function examplePath(s: StructureOptions): string {
  const parts: string[] = [];
  if (s.language) parts.push("Latin");
  if (s.category) parts.push("Sans Serif");
  if (s.family && s.alphabet === "always") parts.push("R");
  if (s.family) parts.push("Roboto");
  if (s.weight) parts.push("700 Bold");
  if (s.format) parts.push("TTF");
  parts.push("Roboto-Bold.ttf");
  return parts.join(" / ");
}

interface TreeNode {
  name: string;
  fonts: number;
  children: Map<string, TreeNode>;
}

/** The folders the library WILL have, as a tree with font counts. */
function buildTree(layout: LayoutEntry[]): TreeNode {
  const root: TreeNode = { name: "", fonts: 0, children: new Map() };
  for (const entry of layout) {
    root.fonts += entry.fonts;
    if (entry.path === ".") continue;
    let node = root;
    for (const part of entry.path.split("/")) {
      let child = node.children.get(part);
      if (!child) {
        child = { name: part, fonts: 0, children: new Map() };
        node.children.set(part, child);
      }
      child.fonts += entry.fonts;
      node = child;
    }
  }
  return root;
}

function StructurePreview({ layout, rootName }: { layout: LayoutEntry[]; rootName: string }) {
  const tree = buildTree(layout);
  // Languages start open (so the categories show); everything deeper opens on click.
  const [open, setOpen] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    const walk = (node: TreeNode, path: string, depth: number) => {
      if (depth >= 1) return;
      for (const child of node.children.values()) {
        const childPath = `${path}/${child.name}`;
        initial.add(childPath);
        walk(child, childPath, depth + 1);
      }
    };
    walk(tree, "", 0);
    return initial;
  });
  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const render = (node: TreeNode, path: string, depth: number): React.ReactNode =>
    [...node.children.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((child) => {
        const childPath = `${path}/${child.name}`;
        const expandable = child.children.size > 0;
        const isOpen = open.has(childPath);
        return (
          <div key={childPath}>
            <button
              type="button"
              onClick={() => expandable && toggle(childPath)}
              className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11.5px] text-ink hover:bg-elevated"
              style={{ paddingLeft: depth * 14 + 4 }}
            >
              <FontAwesomeIcon
                icon={expandable ? (isOpen ? faFolderOpen : faFolder) : faFolder}
                className="shrink-0 text-[10px] text-accent"
              />
              <span className="truncate">{child.name}</span>
              <span className="ml-auto shrink-0 text-[10.5px] text-ink-muted">{child.fonts}</span>
            </button>
            {expandable && isOpen && render(child, childPath, depth + 1)}
          </div>
        );
      });

  return (
    <div className="max-h-72 overflow-y-auto rounded-md bg-base p-2" data-testid="structure-preview">
      <div className="mb-1 flex items-center gap-1.5 px-1 text-[11.5px] font-medium text-ink">
        <FontAwesomeIcon icon={faFolderOpen} className="text-[10px] text-accent" />
        {rootName}
        <span className="ml-auto text-[10.5px] font-normal text-ink-muted">{tree.fonts} fonts</span>
      </div>
      {render(tree, "", 1)}
    </div>
  );
}

/** ~1 s per font for woff2 (measured); woff is much faster. Only a rough guide. */
function conversionHint(count: number, formats: string[]): string | null {
  if (count < 25) return null;
  const perFile = formats.includes("woff2") ? 1.3 : 0.1;
  const minutes = Math.max(1, Math.round((count * perFile) / 60));
  return `Converting ${count} files can take a while (about ${minutes} min). It runs in the background - you can keep using Tyleax and cancel at any time; files already done stay done.`;
}

/** `active` is false while another workspace is showing: the app keeps every workspace mounted (hidden with CSS),
 * so anything listening on the window - Curate's shortcuts - must be told to stand down. */
export function Organizer({ active = true }: { active?: boolean }) {
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [libraryId, setLibraryId] = useState<string | null>(null);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[]>([]);
  const [options, setOptions] = useState<OrganizerOptions>(DEFAULT_OPTIONS);
  const [plan, setPlan] = useState<FullPlan | null>(null);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [applyJob, setApplyJob] = useState<ApplyJob | null>(null);
  const applying = applyJob !== null;
  const [tab, setTab] = useState<"organize" | "curate">("organize");
  // Curate is only mounted once it has been opened (it queries the library and classifies a
  // family on mount), and then stays mounted so the person's place and undo history survive.
  const [curateOpened, setCurateOpened] = useState(false);
  useEffect(() => {
    if (tab === "curate") setCurateOpened(true);
  }, [tab]);
  // The library list is loaded once here, then kept fresh three ways: the
  // core announces every registration, rename and removal; coming back to
  // this workspace reloads it (a library created on the Dashboard while you
  // were elsewhere must show up without restarting the app); and the
  // Dashboard's per-library "Organize" button focuses one library directly.
  // The selector keeps its choice whenever that library still exists.
  const libraryIdRef = useRef<string | null>(null);
  libraryIdRef.current = libraryId;
  const loadLibraries = useCallback(async () => {
    try {
      const result = await callCore<{ libraries: Library[] }>("library.list");
      setLibraries(result.libraries);
      const current = libraryIdRef.current;
      if (result.libraries.length === 0) {
        setLibraryId(null);
      } else if (!current || !result.libraries.some((l) => l.id === current)) {
        setLibraryId(result.libraries[0].id);
      }
      return result.libraries;
    } catch (err) {
      setError(describeError(err));
      return [];
    }
  }, []);

  useEffect(() => {
    void loadLibraries();
  }, [loadLibraries]);

  useEffect(() => {
    const reload = () => {
      void loadLibraries();
    };
    const unlisteners = [
      onCoreEvent("library.created", reload),
      onCoreEvent("library.updated", reload),
      onCoreEvent("library.deleted", reload),
    ];
    return () => {
      unlisteners.forEach((u) => u.then((f) => f()));
    };
  }, [loadLibraries]);

  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void loadLibraries();
    wasActive.current = active;
  }, [active, loadLibraries]);

  useEffect(() => {
    return onFocusLibraryOrganizer((id) => {
      void loadLibraries().then((libs) => {
        if (libs.some((l) => l.id === id)) setLibraryId(id);
      });
    });
  }, [loadLibraries]);
  // The one-time analysis (each font's script, each family's category) that a
  // plan needs. It runs as a job with progress instead of freezing the screen.
  const [prepareJob, setPrepareJob] = useState<ApplyJob | null>(null);

  // A previewed plan is a snapshot of the options it was built with. Changing
  // an option afterwards used to leave that stale plan on screen, and "Apply"
  // would apply the OLD plan while the toggles showed the new choice. Any
  // option change now discards the plan so it has to be previewed again.
  function updateOptions(change: (o: OrganizerOptions) => OrganizerOptions) {
    setOptions(change);
    setPlan(null);
  }

  /** "Review & apply my decisions" in Curate: back to the plan, in pure-manual mode so that
   * only what the person decided moves. They can switch to hybrid before previewing. */
  function reviewDecisions() {
    updateOptions((o) => ({ ...o, mode: "manual" }));
    setTab("organize");
  }

  useEffect(() => {
    setReport(null);
    setDuplicates([]);
    setPlan(null);
    setApplyResult(null);
  }, [libraryId]);

  // keepMessages: the rescan after an apply must not wipe what that apply just
  // reported - neither the result summary nor a failure message.
  const refresh = useCallback(async (keepMessages = false) => {
    if (!libraryId) return;
    setBusy(true);
    setPlan(null);
    if (!keepMessages) {
      setError(null);
      setApplyResult(null);
    }
    try {
      const [analysis, dupes] = await Promise.all([
        callCore<AnalysisReport>("organizer.analyze", { libraryId }),
        callCore<{ exactDuplicates: DuplicateGroup[]; metadataDuplicates: DuplicateGroup[] }>(
          "duplicate.find",
          { libraryId },
        ),
      ]);
      setReport(analysis);
      setDuplicates([...dupes.exactDuplicates, ...dupes.metadataDuplicates]);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [libraryId]);

  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  /** Applies a job's state: progress while it runs, the result banner when it ends. */
  const handleJobSnapshot = useCallback((job: JobSnapshot) => {
    if (job.status === "queued" || job.status === "running") {
      setApplyJob({
        id: job.id,
        progress: job.progress,
        total: job.total ?? 0,
        message: job.message ?? "Working…",
      });
      return;
    }
    setApplyJob(null);
    if (job.status === "failed") {
      setError(`Applying the plan failed: ${job.message ?? "unknown error"}. Files already moved stay moved - Time Machine can undo them.`);
    } else if (job.result) {
      setApplyResult(job.result as ApplyResult);
    }
    void refreshRef.current(true);
  }, []);

  // Follow the apply job live, and pick it back up if the person left this
  // workspace and came back while it was still running.
  useEffect(() => {
    let alive = true;
    callCore<{ jobs: JobSnapshot[] }>("jobs.list", { limit: 20 })
      .then((r) => {
        const running = r.jobs.find(
          (j) => j.jobType === "organizer.apply" && (j.status === "running" || j.status === "queued"),
        );
        if (alive && running) handleJobSnapshot(running);
      })
      .catch(() => undefined);

    type Payload = { id: string; jobType: string; progress?: number; total?: number; message?: string; result?: unknown };
    const mine = (p: Payload) => p?.jobType === "organizer.apply";
    const unlisteners = [
      onCoreEvent<Payload>("job.progress", (p) => {
        if (!mine(p)) return;
        setApplyJob((prev) =>
          prev && prev.id !== p.id ? prev : { id: p.id, progress: p.progress ?? 0, total: p.total ?? 0, message: p.message ?? "" },
        );
      }),
      onCoreEvent<Payload>("job.completed", (p) => {
        if (mine(p)) handleJobSnapshot({ id: p.id, jobType: p.jobType, status: "complete", progress: 0, total: 0, message: null, result: p.result });
      }),
      onCoreEvent<Payload>("job.cancelled", (p) => {
        if (mine(p)) handleJobSnapshot({ id: p.id, jobType: p.jobType, status: "cancelled", progress: 0, total: 0, message: null, result: p.result });
      }),
      onCoreEvent<Payload>("job.failed", (p) => {
        if (mine(p)) handleJobSnapshot({ id: p.id, jobType: p.jobType, status: "failed", progress: 0, total: 0, message: p.message ?? null, result: null });
      }),
    ];
    return () => {
      alive = false;
      unlisteners.forEach((u) => u.then((f) => f()));
    };
  }, [handleJobSnapshot]);

  function buildOptionsPayload(): OrganizerOptions | null {
    const conversion = { ...options.conversion };
    if (conversion.enabled && conversion.formats.length === 0) {
      setError("Pick at least one conversion format, or turn off conversion.");
      return null;
    }
    // No review folder is not an error here: the plan says exactly which files
    // are waiting for one, right next to the field to fill in.
    return { ...options, reviewFolder: options.reviewFolder.trim(), conversion };
  }

  /** Runs the analysis job and resolves when it finishes (rejects if it fails or is cancelled). */
  function runPrepare(libraryIdToPrepare: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      type Payload = { id: string; jobType: string; progress?: number; total?: number; message?: string };
      let jobId: string | null = null;
      const early = new Map<string, "complete" | "failed" | "cancelled">();
      const unlisteners: Promise<() => void>[] = [];
      const cleanup = () => {
        unlisteners.forEach((u) => u.then((f) => f()));
        setPrepareJob(null);
      };
      const settle = (id: string, outcome: "complete" | "failed" | "cancelled", message?: string) => {
        if (jobId === null) {
          early.set(id, outcome); // the event beat the jobs.start reply
          return;
        }
        if (id !== jobId) return;
        cleanup();
        if (outcome === "complete") resolve();
        else reject(new Error(outcome === "cancelled" ? "cancelled" : `Analysing the library failed: ${message ?? "unknown error"}`));
      };
      const isPrepare = (p: Payload) => p?.jobType === "organizer.prepare";
      unlisteners.push(
        onCoreEvent<Payload>("job.progress", (p) => {
          if (isPrepare(p) && (jobId === null || p.id === jobId)) {
            setPrepareJob({ id: p.id, progress: p.progress ?? 0, total: p.total ?? 0, message: p.message ?? "" });
          }
        }),
        onCoreEvent<Payload>("job.completed", (p) => isPrepare(p) && settle(p.id, "complete")),
        onCoreEvent<Payload>("job.cancelled", (p) => isPrepare(p) && settle(p.id, "cancelled")),
        onCoreEvent<Payload>("job.failed", (p) => isPrepare(p) && settle(p.id, "failed", p.message)),
      );
      Promise.all(unlisteners)
        .then(() => callCore<{ id: string }>("jobs.start", { jobType: "organizer.prepare", params: { libraryId: libraryIdToPrepare } }))
        .then(({ id }) => {
          jobId = id;
          setPrepareJob({ id, progress: 0, total: 0, message: "Analysing fonts…" });
          const outcome = early.get(id);
          if (outcome) settle(id, outcome);
        })
        .catch((err) => {
          cleanup();
          reject(err);
        });
    });
  }

  async function handleCancelPrepare() {
    if (!prepareJob) return;
    try {
      await callCore("jobs.cancel", { id: prepareJob.id });
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handlePlan() {
    if (!libraryId) return;
    // A plan is built from the scanned catalog, not from the folder itself:
    // with nothing scanned the preview would be an empty "nothing to move"
    // that looks like a broken apply. Say what is actually missing instead.
    if (report && report.totalFiles === 0) {
      setError(
        "This library has no scanned fonts yet - open it in the Font Manager and scan it first (Import → Rescan), then preview the plan.",
      );
      return;
    }
    const payload = buildOptionsPayload();
    if (!payload) return;
    setBusy(true);
    setError(null);
    try {
      await runPrepare(libraryId);
      const result = await callCore<FullPlan>("organizer.planFull", {
        libraryId,
        options: payload,
      });
      setPlan(result);
      setApplyResult(null);
    } catch (err) {
      if (!(err instanceof Error && err.message === "cancelled")) setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleApply() {
    if (!plan || applying) return;
    setError(null);
    setApplyResult(null);
    try {
      const { id } = await callCore<{ id: string }>("jobs.start", {
        jobType: "organizer.apply",
        params: { planId: plan.planId, confirm: true },
      });
      setPlan(null);
      setApplyJob({ id, progress: 0, total: 0, message: "Starting…" });
      // The job may already have finished before we knew its id; look once.
      const { jobs } = await callCore<{ jobs: JobSnapshot[] }>("jobs.list", { limit: 20 });
      const job = jobs.find((j) => j.id === id);
      if (job) handleJobSnapshot(job);
    } catch (err) {
      setError(describeError(err));
    }
  }

  async function handleCancelApply() {
    if (!applyJob) return;
    try {
      await callCore("jobs.cancel", { id: applyJob.id });
      setApplyJob((prev) => (prev ? { ...prev, message: "Stopping after the current file…" } : prev));
    } catch (err) {
      setError(describeError(err));
    }
  }

  function toggleSection(key: string) {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  if (libraries.length === 0) {
    return (
      <EmptyState
        icon={faFolderTree}
        title="Font Organizer"
        description="Register a library on the Dashboard first, then come back here to analyze and organize it."
      />
    );
  }

  /** Full count for a plan series - the plan's lists may be trimmed samples. */
  const planCount = (key: string, list: unknown[] | undefined) => (plan ? seriesCount(plan.totals, list, key) : 0);

  const planCounts = plan
    ? (() => {
        const duplicates = planCount("duplicateMoves", plan.duplicateMoves);
        const setAside = planCount("conflictMoves", plan.conflictMoves) + planCount("unreadableMoves", plan.unreadableMoves);
        return {
          structure: planCount("proposedMoves", plan.proposedMoves),
          duplicates,
          setAside,
          licenses: planCount("licenseMoves", plan.licenseMoves),
          conversions: planCount("conversions", plan.conversions),
          emptyDirs: planCount("emptyDirs", plan.emptyDirs),
          licensesLeft: planCount("licensesLeftInPlace", plan.licensesLeftInPlace),
          unplaced: planCount("unplaced", plan.unplaced),
          reviewTargets:
            duplicates + setAside +
            planCount("systemFileMoves", plan.systemFileMoves) + planCount("otherFileMoves", plan.otherFileMoves),
        };
      })()
    : null;

  return (
    <div className={`mx-auto px-8 py-8 ${tab === "curate" ? "max-w-6xl" : "max-w-3xl"}`}>
      <header className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink">Font Organizer</h1>
          <p className="mt-1 text-[13px] text-ink-muted">
            Non-destructive by default - nothing moves until you review and confirm a plan.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={libraryId ?? ""}
            aria-label="Library"
            onChange={(e) => setLibraryId(e.target.value)}
            disabled={applying}
            className="rounded border border-hairline bg-surface px-2 py-1.5 text-[12px] text-ink outline-none focus:border-accent"
          >
            {libraries.map((lib) => (
              <option key={lib.id} value={lib.id}>
                {lib.name}
              </option>
            ))}
          </select>
          {tab === "organize" && (
            <button
              onClick={() => void refresh()}
              disabled={busy || applying}
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
            >
              <FontAwesomeIcon icon={faRotate} className={`text-[10px] ${busy ? "animate-spin" : ""}`} />
              {busy ? "Scanning…" : report ? "Scan again" : "Scan"}
            </button>
          )}
          {tab === "organize" && libraryId && (
            <button
              onClick={() => openLibraryInManager(libraryId)}
              title="Show this library's fonts in the Font Manager"
              className="flex items-center gap-1.5 rounded-md border border-hairline px-3 py-1.5 text-[12px] font-medium text-ink-muted transition hover:text-ink"
            >
              <FontAwesomeIcon icon={faFont} className="text-[10px]" />
              Font Manager
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="mb-4 rounded-md border border-danger/30 bg-danger/10 p-3 text-[12px] text-danger">
          {error}
        </div>
      )}

      <div role="tablist" aria-label="Organizer mode" className="mb-5 flex gap-1 border-b border-hairline">
        {([
          ["organize", "Organize"],
          ["curate", "Curate by hand"],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-3 py-2 text-[12.5px] transition ${
              tab === id ? "border-accent font-medium text-ink" : "border-transparent text-ink-muted hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Curate stays mounted (after its first visit) while the other tab shows. */}
      {curateOpened && (
        <div hidden={tab !== "curate"}>
          <Curate libraryId={libraryId} active={active && tab === "curate"} onReview={reviewDecisions} />
        </div>
      )}

      <div hidden={tab !== "organize"}>
      {/* Analysis report */}
      {report ? (
        <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
          <h2 className="mb-3 text-[13px] font-semibold text-ink">Library Analysis</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-[12px] sm:grid-cols-3">
            <Stat label="Families" value={String(report.totalFamilies)} />
            <Stat label="Files" value={String(report.totalFiles)} />
            <Stat label="Variable" value={String(report.variableFonts)} />
            <Stat label="Static" value={String(report.staticFonts)} />
            <Stat label="Avg family size" value={String(report.averageFamilySize)} />
            <Stat label="Incomplete metadata" value={String(report.fontsWithIncompleteMetadata)} />
          </dl>
          {report.largestFamilies.length > 0 && (
            <div className="mt-3 border-t border-hairline pt-3">
              <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Largest families
              </p>
              <ul className="space-y-1">
                {report.largestFamilies.map((f) => (
                  <li key={f.name} className="flex justify-between text-[12px]">
                    <span className="text-ink">{f.name}</span>
                    <span className="text-ink-muted">{f.fileCount} files</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ) : (
        !busy && (
          <p className="mb-5 rounded-md border border-hairline bg-surface p-4 text-[12px] text-ink-muted">
            Analysis hasn't run for this library yet. Click <span className="font-medium text-ink">Scan</span> above to
            check its health and find duplicates - this can take a moment for large libraries.
          </p>
        )
      )}

      {/* Duplicates overview */}
      <section className="mb-5 rounded-lg border border-hairline bg-surface p-5">
        <h2 className="mb-3 text-[13px] font-semibold text-ink">Duplicate Management</h2>
        {duplicates.length === 0 ? (
          <p className="py-2 text-[12px] text-ink-muted">
            {busy ? "Scanning for duplicates…" : "No duplicates found."}
          </p>
        ) : (
          <ul className="space-y-3">
            {duplicates.map((group, i) => (
              <li key={i} className="rounded-md bg-elevated p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-warning">
                  <FontAwesomeIcon icon={faCopy} />
                  {group.reason === "identical_file" ? "Identical files" : "Same style, different file"}
                </div>
                {group.fonts.map((f) => (
                  <p key={f.id} className="truncate font-mono text-[11px] text-ink-muted">
                    {f.filePath}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[11px] text-ink-muted">
          Duplicates are never deleted - the full-scale plan below moves them (unchanged) to a folder you choose.
        </p>
      </section>

      {/* Full-scale organization */}
      <section className="rounded-lg border border-hairline bg-surface p-5">
        <div className="mb-1 flex items-center gap-2">
          <FontAwesomeIcon icon={faArrowsUpDownLeftRight} className="text-[12px] text-accent" />
          <h2 className="text-[13px] font-semibold text-ink">Full-scale organization</h2>
        </div>
        <p className="mb-4 text-[11px] text-ink-muted">
          Rebuild your library as clean, nested folders you can browse by hand - even without Tyleax:{" "}
          <span className="text-ink">Language › Category › Family</span>. Nothing is ever deleted: anything that
          doesn’t belong (duplicates, name clashes, unreadable files) is moved to a review folder you choose.
        </p>

        {/* Options */}
        <div className="mb-4 grid gap-5 rounded-md bg-elevated p-4 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Folder structure</p>
            <div className="mb-2 rounded-md bg-base px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-ink" data-testid="example-path">
              {examplePath(options.structure)}
            </div>
            <div className="divide-y divide-hairline">
              <Toggle
                checked={options.structure.language}
                onChange={(v) => updateOptions((o) => ({ ...o, structure: { ...o.structure, language: v } }))}
                label="Language folder"
                description="Latin, Persian, Arabic, Cyrillic, Greek…"
              />
              <Toggle
                checked={options.structure.category}
                onChange={(v) => updateOptions((o) => ({ ...o, structure: { ...o.structure, category: v } }))}
                label="Category folder"
                description="Sans Serif, Serif, Monospace, Script, Handwriting, Display, Symbols"
              />
              <Toggle
                checked={options.structure.family}
                onChange={(v) => updateOptions((o) => ({ ...o, structure: { ...o.structure, family: v } }))}
                label="Family folder"
                description="One folder per font family, so all its styles stay together"
              />
              {options.structure.family && (
                <div className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-[12px] text-ink">A-Z index</p>
                    <p className="text-[11px] text-ink-muted">Letter folders keep big categories quick to scan</p>
                  </div>
                  <select
                    aria-label="A-Z index"
                    value={options.structure.alphabet}
                    onChange={(e) =>
                      updateOptions((o) => ({ ...o, structure: { ...o.structure, alphabet: e.target.value as AlphabetMode } }))
                    }
                    className="rounded border border-hairline bg-base px-2 py-1 text-[11px] text-ink outline-none focus:border-accent"
                  >
                    <option value="auto">Automatic (big categories only)</option>
                    <option value="always">Always</option>
                    <option value="never">Never</option>
                  </select>
                </div>
              )}
              <Toggle
                checked={options.structure.weight}
                onChange={(v) => updateOptions((o) => ({ ...o, structure: { ...o.structure, weight: v } }))}
                label="Weight folders"
                description="Inside each family: 400 Regular, 700 Bold…"
              />
              <Toggle
                checked={options.structure.format}
                onChange={(v) => updateOptions((o) => ({ ...o, structure: { ...o.structure, format: v } }))}
                label="Format folders"
                description="Inside each family: TTF, OTF, WOFF2"
              />
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Families you haven’t decided by hand</p>
              <select
                aria-label="Families I haven't decided"
                value={options.mode}
                onChange={(e) => updateOptions((o) => ({ ...o, mode: e.target.value as OrganizeMode }))}
                className="w-full rounded border border-hairline bg-base px-2 py-1.5 text-[11.5px] text-ink outline-none focus:border-accent"
              >
                <option value="automatic">Organize them automatically (hybrid)</option>
                <option value="manual">Leave them where they are (pure manual)</option>
              </select>
              <p className="mt-1 text-[11px] text-ink-muted">
                Families you decided in <span className="text-ink">Curate by hand</span> are always filed exactly where you put them, in either
                mode.
              </p>
            </div>
            <div>
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                Review folder - nothing is ever deleted
              </p>
              <input
                aria-label="Review folder"
                value={options.reviewFolder}
                onChange={(e) => updateOptions((o) => ({ ...o, reviewFolder: e.target.value }))}
                placeholder={reviewFolderSuggestion(libraries.find((l) => l.id === libraryId))}
                className="w-full rounded border border-hairline bg-base px-2 py-1.5 font-mono text-[11px] text-ink outline-none focus:border-accent"
              />
              {!options.reviewFolder.trim() && (
                <button
                  type="button"
                  onClick={() =>
                    updateOptions((o) => ({
                      ...o,
                      reviewFolder: reviewFolderSuggestion(libraries.find((l) => l.id === libraryId)),
                    }))
                  }
                  className="mt-1.5 rounded border border-hairline px-2 py-1 text-[11px] text-ink-muted transition hover:text-ink"
                >
                  Use suggested folder
                </button>
              )}
              <p className="mt-1 text-[11px] text-ink-muted">
                Files that don’t belong in the library are moved here, with a README and a spreadsheet
                (REVIEW_MANIFEST.csv) saying what each one is and where it came from. Pick a folder{" "}
                <span className="text-ink">outside</span> your font library.
              </p>
              <div className="mt-2 divide-y divide-hairline">
                <Toggle
                  checked={options.duplicates.enabled}
                  onChange={(v) => updateOptions((o) => ({ ...o, duplicates: { ...o.duplicates, enabled: v } }))}
                  label="Move duplicates here"
                  description="Identical copies; the one already in the right place is kept"
                />
                {options.duplicates.enabled && (
                  <label className="flex items-center gap-2 py-2 pl-1 text-[11px] text-ink-muted">
                    <input
                      type="checkbox"
                      checked={options.duplicates.includeMetadata}
                      onChange={(e) =>
                        updateOptions((o) => ({ ...o, duplicates: { ...o.duplicates, includeMetadata: e.target.checked } }))
                      }
                      className="accent-accent"
                    />
                    Also same style from another source (different file)
                  </label>
                )}
                <Toggle
                  checked={options.unreadable}
                  onChange={(v) => updateOptions((o) => ({ ...o, unreadable: v }))}
                  label="Move unreadable font files here"
                  description="Corrupt, truncated or empty files that can’t be opened"
                />
              </div>
              <p className="mt-1 text-[11px] text-ink-muted">
                Fonts whose file name is already taken in their destination folder are moved here too.
              </p>
            </div>

            <Toggle
              checked={options.licenses}
              onChange={(v) => updateOptions((o) => ({ ...o, licenses: v }))}
              label="Keep license files with their family"
              description="Moved into the family folder - only when everything beside it is one family"
            />

            <div>
              <div className="mb-1 flex items-center justify-between">
                <p className="text-[11px] font-medium uppercase tracking-wide text-ink-muted">Convert formats</p>
                <Toggle
                  checked={options.conversion.enabled}
                  onChange={(v) => updateOptions((o) => ({ ...o, conversion: { ...o.conversion, enabled: v } }))}
                  label=""
                />
              </div>
              {options.conversion.enabled && (
                <div className="flex flex-wrap gap-1.5">
                  {CONVERSION_FORMATS.map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() =>
                        updateOptions((o) => {
                          const has = o.conversion.formats.includes(fmt);
                          return {
                            ...o,
                            conversion: {
                              ...o.conversion,
                              formats: has
                                ? o.conversion.formats.filter((f) => f !== fmt)
                                : [...o.conversion.formats, fmt],
                            },
                          };
                        })
                      }
                      className={`rounded px-2 py-0.5 font-mono text-[10.5px] transition ${
                        options.conversion.formats.includes(fmt)
                          ? "bg-accent text-base"
                          : "border border-hairline text-ink-muted hover:text-ink"
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Toggle
              checked={options.cleanupEmptyDirs}
              onChange={(v) => updateOptions((o) => ({ ...o, cleanupEmptyDirs: v }))}
              label="Tidy up empty folders afterwards"
              description="Only folders with nothing inside - no file is ever removed"
            />
          </div>
        </div>

        {prepareJob && (
          <div className="mb-4 rounded-md border border-hairline bg-elevated p-3 text-[12px]">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
                <FontAwesomeIcon icon={faRotate} className="animate-spin text-[10px] text-accent" />
                Analysing your fonts…
                {prepareJob.total > 0 && (
                  <span className="font-normal text-ink-muted">
                    {prepareJob.progress} of {prepareJob.total} families
                  </span>
                )}
              </span>
              <button
                onClick={handleCancelPrepare}
                className="shrink-0 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-base">
              <div
                className="h-full rounded bg-accent transition-[width]"
                style={{ width: `${prepareJob.total > 0 ? Math.min(100, Math.round((prepareJob.progress / prepareJob.total) * 100)) : 4}%` }}
              />
            </div>
            <p className="mt-2 text-[11px] text-ink-muted">
              Working out each family’s language and category (looking at the letter shapes where a font doesn’t say). This is
              done once and remembered; nothing on disk changes.
            </p>
          </div>
        )}

        <div className="mb-4 flex items-center justify-end">
          {!plan && (
            <button
              onClick={handlePlan}
              disabled={busy || applying}
              className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
            >
              {busy ? "Building plan…" : "Preview plan"}
            </button>
          )}
        </div>

        {/* Apply progress - the plan runs as a background job */}
        {applyJob && (
          <div className="mb-4 rounded-md border border-hairline bg-elevated p-3 text-[12px]">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
                <FontAwesomeIcon icon={faRotate} className="animate-spin text-[10px] text-accent" />
                Applying plan…
                {applyJob.total > 0 && (
                  <span className="font-normal text-ink-muted">
                    {applyJob.progress} of {applyJob.total}
                  </span>
                )}
              </span>
              <button
                onClick={handleCancelApply}
                className="shrink-0 rounded-md border border-hairline px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-base">
              <div
                className="h-full rounded bg-accent transition-[width]"
                style={{ width: `${applyJob.total > 0 ? Math.min(100, Math.round((applyJob.progress / applyJob.total) * 100)) : 4}%` }}
              />
            </div>
            <p className="mt-2 truncate font-mono text-[10.5px] text-ink-muted">{applyJob.message}</p>
            <p className="mt-1 text-[11px] text-ink-muted">
              You can keep using Tyleax. Cancelling stops after the current file - what is already done stays done and can be undone from Time Machine.
            </p>
          </div>
        )}

        {/* Apply result */}
        {applyResult && (
          <div
            className={`mb-4 rounded-md border p-3 text-[12px] ${
              applyResult.cancelled
                ? "border-warning/30 bg-warning/10 text-warning"
                : "border-success/30 bg-success/10 text-success"
            }`}
          >
            <p className="mb-1 flex items-center gap-2 font-medium">
              <FontAwesomeIcon icon={applyResult.cancelled ? faTriangleExclamation : faCheck} />
              {applyResult.cancelled
                ? `Stopped${applyResult.totalSteps ? ` after ${applyResult.completedSteps ?? 0} of ${applyResult.totalSteps} steps` : ""} - `
                : "Done - "}
              {summarizeResult(applyResult)}
            </p>
            {applyResult.reviewFolder &&
              seriesCount(applyResult.totals, applyResult.duplicatesMoved, "duplicatesMoved") +
                seriesCount(applyResult.totals, applyResult.conflictsMoved, "conflictsMoved") +
                seriesCount(applyResult.totals, applyResult.unreadableMoved, "unreadableMoved") +
                seriesCount(applyResult.totals, applyResult.systemFilesMoved, "systemFilesMoved") +
                seriesCount(applyResult.totals, applyResult.otherFilesMoved, "otherFilesMoved") > 0 && (
                <p className="break-all text-ink">
                  Set-aside files are in <span className="font-mono">{applyResult.reviewFolder}</span> - open REVIEW_MANIFEST.csv
                  there to see what each one is and where it came from. Nothing was deleted.
                </p>
              )}
            {seriesCount(applyResult.totals, applyResult.conversionsFailed, "conversionsFailed") > 0 && (
              <p className="text-warning">
                {seriesCount(applyResult.totals, applyResult.conversionsFailed, "conversionsFailed")} conversion
                {seriesCount(applyResult.totals, applyResult.conversionsFailed, "conversionsFailed") === 1 ? "" : "s"} skipped (
                {applyResult.conversionsFailed.map((c) => c.reason).join(", ")}).
              </p>
            )}
            {seriesCount(applyResult.totals, applyResult.skipped, "skipped") > 0 && (
              <p className="text-warning">
                {seriesCount(applyResult.totals, applyResult.skipped, "skipped")} operation
                {seriesCount(applyResult.totals, applyResult.skipped, "skipped") === 1 ? "" : "s"} skipped (
                {[...new Set(applyResult.skipped.map((x) => x.reason))].slice(0, 3).join("; ")}). Nothing was overwritten.
              </p>
            )}
          </div>
        )}

        {/* Plan review */}
        {plan && (
          <div className="rounded-md border border-hairline p-3">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.structure} move{planCounts?.structure === 1 ? "" : "s"}
              </span>
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.duplicates} duplicate{planCounts?.duplicates === 1 ? "" : "s"}
              </span>
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.setAside} set aside
              </span>
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.licenses} license{planCounts?.licenses === 1 ? "" : "s"}
              </span>
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.conversions} conversion{planCounts?.conversions === 1 ? "" : "s"}
              </span>
              <span className="rounded bg-elevated px-2 py-1 text-[11px] text-ink">
                {planCounts?.emptyDirs} empty folder{planCounts?.emptyDirs === 1 ? "" : "s"}
              </span>
            </div>

            {plan.curation && (plan.curation.byHand > 0 || plan.organizeMode === "manual") && (
              <p className="mb-3 text-[11.5px] text-ink" data-testid="plan-curation">
                {plan.curation.byHand} {plan.curation.byHand === 1 ? "family" : "families"} placed by your decisions
                {plan.organizeMode === "manual"
                  ? `, ${plan.curation.leftInPlace} left in place.`
                  : `, ${plan.curation.undecided} organized automatically.`}
              </p>
            )}

            {conversionHint(planCounts?.conversions ?? 0, plan.options.conversion.formats) && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-[11px] text-ink">
                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0 text-warning" />
                {conversionHint(planCounts?.conversions ?? 0, plan.options.conversion.formats)}
              </div>
            )}

            {plan.warnings.map((w) => (
              <div
                key={w.code + w.message}
                className="mb-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-[11px] text-ink"
              >
                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0 text-warning" />
                {w.message}
              </div>
            ))}

            {plan.reviewFolder && (planCounts?.reviewTargets ?? 0) > 0 && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-hairline bg-elevated p-2.5 text-[11px] text-ink">
                <FontAwesomeIcon icon={faFolderOpen} className="mt-0.5 shrink-0 text-accent" />
                <span>
                  {planCounts?.reviewTargets} file(s) will be moved to{" "}
                  <span className="break-all font-mono text-accent">{plan.reviewFolder}</span> so you can check them later -
                  nothing is deleted.
                </span>
              </div>
            )}

            {plan.notIndexed > 0 && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-hairline bg-elevated p-2.5 text-[11px] text-ink">
                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0 text-ink-muted" />
                {plan.notIndexed} font file{plan.notIndexed === 1 ? " is" : "s are"} in this folder but not scanned yet, so
                they are left alone. Rescan the library first to include them.
              </div>
            )}

            {(planCounts?.licensesLeft ?? 0) > 0 && (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-hairline bg-elevated p-2.5 text-[11px] text-ink">
                <FontAwesomeIcon icon={faScaleBalanced} className="mt-0.5 shrink-0 text-ink-muted" />
                {planCounts?.licensesLeft} license file{planCounts?.licensesLeft === 1 ? "" : "s"} sit
                {planCounts?.licensesLeft === 1 ? "s" : ""} beside fonts of several different families, so it can’t be
                known whose they are - {planCounts?.licensesLeft === 1 ? "it stays" : "they stay"} where
                {planCounts?.licensesLeft === 1 ? " it is" : " they are"}.
              </div>
            )}

            <div className="mb-3">
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-ink-muted">
                What your library will look like · {plan.summary.families} families
              </p>
              <StructurePreview layout={plan.layout} rootName={plan.root.split(/[\\/]/).filter(Boolean).pop() ?? plan.root} />
              {planCount("layout", plan.layout) > plan.layout.length && (
                <p className="mt-1 text-[11px] text-ink-muted">
                  The tree shows a sample of {plan.layout.length} of {planCount("layout", plan.layout)} family folders - the
                  full plan has them all.
                </p>
              )}
              {plan.summary.alphabetFolders.length > 0 && (
                <p className="mt-1 text-[11px] text-ink-muted">
                  A-Z letter folders are used inside: {plan.summary.alphabetFolders.join(", ")}.
                </p>
              )}
            </div>

            <PlanSection
              icon={faArrowsUpDownLeftRight}
              title="Structure moves"
              open={openSections}
              sectionKey="structure"
              count={planCount("proposedMoves", plan.proposedMoves)}
              onToggle={toggleSection}
            >
              {planCount("proposedMoves", plan.proposedMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">Already organized - nothing to move.</p>
              ) : (
                <MoveList
                  moves={plan.proposedMoves.map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("proposedMoves", plan.proposedMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faCopy}
              title="Duplicates (moved to the review folder)"
              open={openSections}
              sectionKey="duplicates"
              count={planCount("duplicateMoves", plan.duplicateMoves)}
              onToggle={toggleSection}
            >
              {planCount("duplicateMoves", plan.duplicateMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">No duplicates to set aside (or that option is off).</p>
              ) : (
                <MoveList
                  moves={plan.duplicateMoves.map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("duplicateMoves", plan.duplicateMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faCopy}
              title="Name conflicts (moved to the review folder)"
              open={openSections}
              sectionKey="conflicts"
              count={planCount("conflictMoves", plan.conflictMoves) + (planCounts?.unplaced ?? 0)}
              onToggle={toggleSection}
            >
              {planCount("conflictMoves", plan.conflictMoves) + (planCounts?.unplaced ?? 0) === 0 ? (
                <p className="text-[11px] text-ink-muted">No two fonts want the same file name in the same folder.</p>
              ) : (
                <MoveList
                  moves={[
                    ...plan.conflictMoves.map((m) => ({ from: m.from, to: m.to })),
                    ...plan.unplaced.map((m) => ({ from: m.from, to: m.to, note: "left in place - needs a review folder" })),
                  ]}
                  total={planCount("conflictMoves", plan.conflictMoves) + (planCounts?.unplaced ?? 0)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faTriangleExclamation}
              title="Unreadable font files (moved to the review folder)"
              open={openSections}
              sectionKey="unreadable"
              count={planCount("unreadableMoves", plan.unreadableMoves)}
              onToggle={toggleSection}
            >
              {planCount("unreadableMoves", plan.unreadableMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">Every font file in the library can be opened.</p>
              ) : (
                <MoveList
                  moves={plan.unreadableMoves.map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("unreadableMoves", plan.unreadableMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faFolder}
              title="Extra files moving with their family"
              open={openSections}
              sectionKey="sidecars"
              count={planCount("sidecarMoves", plan.sidecarMoves)}
              onToggle={toggleSection}
            >
              {planCount("sidecarMoves", plan.sidecarMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">
                  Nothing beside the fonts in the folders being placed (documentation, sources… move with their family).
                </p>
              ) : (
                <MoveList
                  moves={(plan.sidecarMoves ?? []).map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("sidecarMoves", plan.sidecarMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faTriangleExclamation}
              title="System files (moved to the review folder)"
              open={openSections}
              sectionKey="systemFiles"
              count={planCount("systemFileMoves", plan.systemFileMoves)}
              onToggle={toggleSection}
            >
              {planCount("systemFileMoves", plan.systemFileMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">No .DS_Store / Thumbs.db litter in the library.</p>
              ) : (
                <MoveList
                  moves={(plan.systemFileMoves ?? []).map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("systemFileMoves", plan.systemFileMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faFolderOpen}
              title="Leftover files (moved to the review folder)"
              open={openSections}
              sectionKey="otherFiles"
              count={planCount("otherFileMoves", plan.otherFileMoves)}
              onToggle={toggleSection}
            >
              {planCount("otherFileMoves", plan.otherFileMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">
                  Every file sits in a folder that still holds fonts, so nothing is orphaned.
                </p>
              ) : (
                <MoveList
                  moves={(plan.otherFileMoves ?? []).map((m) => ({ from: m.from, to: m.to }))}
                  total={planCount("otherFileMoves", plan.otherFileMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faScaleBalanced}
              title="License files"
              open={openSections}
              sectionKey="licenses"
              count={planCount("licenseMoves", plan.licenseMoves)}
              onToggle={toggleSection}
            >
              {planCount("licenseMoves", plan.licenseMoves) === 0 ? (
                <p className="text-[11px] text-ink-muted">No license files to move.</p>
              ) : (
                <MoveList
                  moves={plan.licenseMoves.map((m) => ({
                    from: m.licensePath,
                    to: m.to,
                    note: m.copy ? "copy" : "move",
                  }))}
                  total={planCount("licenseMoves", plan.licenseMoves)}
                />
              )}
            </PlanSection>

            <PlanSection
              icon={faFileArrowUp}
              title="Format conversions"
              open={openSections}
              sectionKey="conversions"
              count={planCount("conversions", plan.conversions)}
              onToggle={toggleSection}
            >
              {planCount("conversions", plan.conversions) === 0 ? (
                <p className="text-[11px] text-ink-muted">Nothing to convert (or conversion is off).</p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {plan.conversions.map((c, i) => (
                    <p key={i} className="font-mono text-[10.5px] text-ink-muted">
                      <span className="text-ink">{c.sourceFormat}</span> →{" "}
                      <span className="text-ink">{c.targetFormat}</span> · {c.output}
                    </p>
                  ))}
                  {planCount("conversions", plan.conversions) > plan.conversions.length && (
                    <p className="pt-1 font-mono text-[10.5px] text-ink-muted/70">
                      …showing the first {plan.conversions.length} of {planCount("conversions", plan.conversions)}.
                    </p>
                  )}
                </div>
              )}
            </PlanSection>

            <PlanSection
              icon={faTrash}
              title="Empty folders to tidy up"
              open={openSections}
              sectionKey="empty"
              count={planCount("emptyDirs", plan.emptyDirs)}
              onToggle={toggleSection}
            >
              {planCount("emptyDirs", plan.emptyDirs) === 0 ? (
                <p className="text-[11px] text-ink-muted">No empty folders will be touched.</p>
              ) : (
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {plan.emptyDirs.map((dir) => (
                    <p key={dir} className="font-mono text-[10.5px] text-ink-muted">
                      {dir}
                    </p>
                  ))}
                  {planCount("emptyDirs", plan.emptyDirs) > plan.emptyDirs.length && (
                    <p className="pt-1 font-mono text-[10.5px] text-ink-muted/70">
                      …showing the first {plan.emptyDirs.length} of {planCount("emptyDirs", plan.emptyDirs)}.
                    </p>
                  )}
                </div>
              )}
            </PlanSection>

            <div className="mt-3 flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-[11px] text-ink">
              <FontAwesomeIcon icon={faTriangleExclamation} className="shrink-0 text-warning" />
              Every file operation is transaction-safe and skips (never overwrites) existing destinations. Verify the
              plan, then apply.
            </div>
            {!plan.reviewFolder && planCounts && planCounts.reviewTargets + planCounts.unplaced > 0 && (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-[11px] text-ink">
                <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 shrink-0 text-warning" />
                <span>
                  {planCounts.reviewTargets + planCounts.unplaced} file(s) need a review folder to be set aside
                  (duplicates, name clashes, unreadable files). Applying now moves the structure only - those files
                  stay where they are. Fill in the review folder above and preview again to include them.
                </span>
              </div>
            )}
            <div className="mt-3 flex justify-end gap-2">
              <button
                onClick={() => setPlan(null)}
                className="rounded-md px-3 py-1.5 text-[12px] text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                onClick={handleApply}
                disabled={busy || applying}
                title={
                  !plan.reviewFolder && planCounts && planCounts.reviewTargets + planCounts.unplaced > 0
                    ? "Moves the folder structure; files needing review stay where they are"
                    : "Moves every file in this plan"
                }
                className="rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-base disabled:opacity-50"
              >
                {applying ? "Applying…" : "Apply plan"}
              </button>
            </div>
          </div>
        )}
      </section>
      </div>
    </div>
  );
}

function PlanSection({
  icon,
  title,
  count,
  open,
  sectionKey,
  onToggle,
  children,
}: {
  icon: IconDefinition;
  title: string;
  count: number;
  open: Set<string>;
  sectionKey: string;
  onToggle: (key: string) => void;
  children: React.ReactNode;
}) {
  const isOpen = open.has(sectionKey);
  return (
    <div className="border-t border-hairline">
      <button
        onClick={() => onToggle(sectionKey)}
        className="flex w-full items-center gap-2 py-2.5 text-left"
      >
        <FontAwesomeIcon icon={isOpen ? faChevronDown : faChevronRight} className="text-[10px] text-ink-muted" />
        <FontAwesomeIcon icon={icon} className="text-[11.5px] text-ink-muted" />
        <span className="text-[12px] font-medium text-ink">{title}</span>
        <span className="ml-auto rounded bg-elevated px-1.5 py-0.5 text-[10.5px] text-ink-muted">{count}</span>
      </button>
      {isOpen && <div className="pb-3 pl-5">{children}</div>}
    </div>
  );
}

function MoveList({ moves, total }: { moves: { from: string; to: string; note?: string }[]; total?: number }) {
  return (
    <div className="max-h-48 space-y-1 overflow-y-auto rounded-md bg-base p-2">
      {moves.map((m, i) => (
        <div key={i} className="font-mono text-[10.5px] text-ink-muted">
          <span className="text-ink">{m.from.split(/[\\/]/).pop()}</span>
          <span className="mx-1.5">→</span>
          <span className="break-all">{m.to}</span>
          {m.note && <span className="ml-1.5 text-ink-muted/60">({m.note})</span>}
        </div>
      ))}
      {total !== undefined && total > moves.length && (
        <p className="pt-1 font-mono text-[10.5px] text-ink-muted/70">…showing the first {moves.length} of {total}.</p>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}
