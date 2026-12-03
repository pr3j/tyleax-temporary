/**
 * A minimal, polymorphic shape for "a thing the Inspector can show
 * properties for." Concrete domain types (Font, Family, Project, ...)
 * arrive with the stages that own them (Stage 3's database, Stage 4's
 * font engine); this is deliberately just enough structure for Stage 2
 * to close the loop between "something is selected" and "the Inspector
 * shows it" using what already exists - libraries.
 */
export interface PropertyEntry {
  label: string;
  value: string;
  /** Rendered in the UI's data font (IBM Plex Mono) - paths, ids, hashes. */
  mono?: boolean;
}

export interface TyleaxObject {
  id: string;
  type: string;
  displayName: string;
  properties: PropertyEntry[];
}

export function libraryToObject(lib: {
  id: string;
  name: string;
  rootPath: string;
  libraryType: string;
  createdAt: string;
  lastScannedAt: string | null;
}): TyleaxObject {
  return {
    id: lib.id,
    type: "library",
    displayName: lib.name,
    properties: [
      { label: "Type", value: lib.libraryType.replace("_", " ") },
      { label: "Root path", value: lib.rootPath, mono: true },
      { label: "Created", value: new Date(lib.createdAt).toLocaleString() },
      {
        label: "Last verified",
        value: lib.lastScannedAt ? new Date(lib.lastScannedAt).toLocaleString() : "Never",
      },
      { label: "Id", value: lib.id, mono: true },
    ],
  };
}

export function projectToObject(project: {
  id: string;
  name: string;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}): TyleaxObject {
  return {
    id: project.id,
    type: "project",
    displayName: project.name,
    properties: [
      { label: "Status", value: project.status },
      { label: "Description", value: project.description || "-" },
      { label: "Created", value: new Date(project.createdAt).toLocaleString() },
      { label: "Updated", value: new Date(project.updatedAt).toLocaleString() },
      { label: "Id", value: project.id, mono: true },
    ],
  };
}

export function journalEntryToObject(entry: {
  id: string;
  title: string;
  body: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}): TyleaxObject {
  const wordCount = entry.body.trim() ? entry.body.trim().split(/\s+/).length : 0;
  return {
    id: entry.id,
    type: "journal entry",
    displayName: entry.title,
    properties: [
      { label: "Word count", value: String(wordCount) },
      { label: "Linked project", value: entry.projectId ?? "None", mono: !!entry.projectId },
      { label: "Created", value: new Date(entry.createdAt).toLocaleString() },
      { label: "Updated", value: new Date(entry.updatedAt).toLocaleString() },
      { label: "Id", value: entry.id, mono: true },
    ],
  };
}

export interface FontSummary {
  id: string;
  fileName: string;
  format: string;
  styleName: string | null;
  weight: number;
  width: number;
  isItalic: boolean;
  isVariable: boolean;
  designer: string | null;
  foundry: string | null;
  license: string | null;
  glyphCount: number;
  fileSize: number;
  unicodeCoverage: Record<string, boolean>;
  activatedAt: string | null;
  activationCount?: number;
  isFavorite?: boolean;
}

export function fontToObject(font: FontSummary): TyleaxObject {
  const scripts = Object.entries(font.unicodeCoverage)
    .filter(([, supported]) => supported)
    .map(([script]) => script)
    .join(", ");

  return {
    id: font.id,
    type: "font",
    displayName: font.fileName,
    properties: [
      { label: "Style", value: font.styleName || "Regular" },
      { label: "Weight", value: String(font.weight) },
      { label: "Width", value: String(font.width) },
      { label: "Italic", value: font.isItalic ? "Yes" : "No" },
      { label: "Variable", value: font.isVariable ? "Yes" : "No" },
      { label: "Format", value: font.format.toUpperCase() },
      { label: "Glyphs", value: String(font.glyphCount) },
      { label: "File size", value: `${(font.fileSize / 1024).toFixed(1)} KB` },
      { label: "Designer", value: font.designer || "-" },
      { label: "Foundry", value: font.foundry || "-" },
      { label: "Scripts", value: scripts || "-" },
      { label: "Id", value: font.id, mono: true },
    ],
  };
}
