/**
 * The workspace registry. Every workspace the product plan calls for is
 * listed here so the shell's navigation is complete, and every workspace in
 * this list is real: the "coming in Stage N" placeholder that used to back
 * unfinished entries (and the standalone Search / Search Playground screens,
 * superseded by Font Manager's chart search) have been deleted.
 *
 * This is deliberately a plain config array, not the full pluggable
 * workspace framework described in Stage 2 (registration API, panel
 * docking, per-workspace state persistence) - that abstraction is a
 * larger undertaking than any single stage's workspace additions have
 * needed so far.
 */
import {
  faGaugeHigh,
  faFolderTree,
  faFont,
  faTableColumns,
  faLayerGroup,
  faStamp,
  faImages,
  faPalette,
  faBookOpen,
  faDatabase,
  faGears,
  faGear,
  faClockRotateLeft,
  faChartLine,
  faWandMagicSparkles,
  type IconDefinition,
} from "@fortawesome/free-solid-svg-icons";

export interface WorkspaceDef {
  id: string;
  label: string;
  icon: IconDefinition;
  description: string;
  /** Development stage (from the project's own roadmap) this workspace ships in. */
  stage: number;
  /** Sidebar/CommandPalette show a "Stage N" hint for an entry that is not
   * implemented yet; leave it unset only for a planned, not-yet-built workspace. */
  implemented?: boolean;
}

export const WORKSPACES: WorkspaceDef[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: faGaugeHigh,
    description: "An overview of your libraries, recent activity, and the core engine's health.",
    stage: 1,
    implemented: true,
  },
  {
    id: "organizer",
    label: "Font Organizer",
    icon: faFolderTree,
    description: "Scan, de-duplicate, repair, and organize font libraries safely.",
    stage: 4,
    implemented: true,
  },
  {
    id: "manager",
    label: "Font Manager",
    icon: faFont,
    description: "Browse every installed and library font with rich, sortable metadata - including chart search over contrast, weight, proportion, and x-height.",
    stage: 4,
    implemented: true,
  },
  {
    id: "comparison",
    label: "Comparison Studio",
    icon: faTableColumns,
    description: "Set fonts side by side at matched sizes to compare shape, rhythm, and texture.",
    stage: 6,
    implemented: true,
  },
  {
    id: "collections",
    label: "Collections",
    icon: faLayerGroup,
    description: "Curate hand-picked groups of fonts across libraries and families.",
    stage: 6,
    implemented: true,
  },
  {
    id: "templates",
    label: "Templates",
    icon: faStamp,
    description: "Reusable layouts for specimens, comparisons, and exports.",
    stage: 6,
    implemented: true,
  },
  {
    id: "moodboards",
    label: "Moodboards",
    icon: faImages,
    description: "Collect type, color, and imagery references for a project's direction.",
    stage: 6,
    implemented: true,
  },
  {
    id: "brand-systems",
    label: "Brand Systems",
    icon: faPalette,
    description: "Define and document typography rules for a brand's full identity system.",
    stage: 6,
    implemented: true,
  },
  {
    id: "journal",
    label: "Typography Journal",
    icon: faBookOpen,
    description: "A running log of typographic decisions, notes, and discoveries over time.",
    stage: 3,
    implemented: true,
  },
  {
    id: "knowledge-base",
    label: "Knowledge Base",
    icon: faDatabase,
    description: "Everything Tyleax knows about your fonts, connected and cross-referenced.",
    stage: 7,
    implemented: true,
  },
  {
    id: "automation",
    label: "Automation",
    icon: faGears,
    description: "Workflows that react to library events, jobs, or a schedule - plus Job Monitor and Plugin Manager.",
    stage: 8,
    implemented: true,
  },
  {
    id: "ai",
    label: "AI",
    icon: faWandMagicSparkles,
    description: "Bring your own provider - chat with explicit, user-built context. Fully optional; nothing here runs on its own.",
    stage: 9,
    implemented: true,
  },
  {
    id: "recovery",
    label: "Recovery Center",
    icon: faClockRotateLeft,
    description: "Review and undo past operations using the transaction-safe history.",
    stage: 7,
    implemented: true,
  },
  {
    id: "performance",
    label: "Performance Profiler",
    icon: faChartLine,
    description: "See where time goes - scan speed, search latency, memory over time.",
    stage: 10,
    implemented: true,
  },
  {
    id: "settings",
    label: "Settings",
    icon: faGear,
    description: "Preferences, library roots, themes, and integrations.",
    stage: 2,
    implemented: true,
  },
];

export function getWorkspace(id: string): WorkspaceDef {
  const found = WORKSPACES.find((w) => w.id === id);
  return found ?? WORKSPACES[0];
}
