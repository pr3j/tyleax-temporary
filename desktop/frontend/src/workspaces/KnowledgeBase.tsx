import { useCallback, useEffect, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  faDatabase,
  faDna,
  faBookOpen,
  faLink,
  faTableColumns,
  faLayerGroup,
  faPalette,
  faImages,
  faMagnifyingGlass,
} from "@fortawesome/free-solid-svg-icons";
import { callCore, onCoreEvent } from "../core/client";
import { describeError } from "../core/describeError";
import { useOnActivate } from "../core/useOnActivate";
import { EmptyState } from "../components/ui/EmptyState";

interface FontOption {
  id: string;
  fileName: string;
}

interface FontProfile {
  fontId: string;
  fileName: string;
  firstImported: string;
  lastIndexed: string | null;
  dna: {
    computedMeasurements: Record<string, unknown>;
    manualTraits: Record<string, unknown>;
  };
  tags: { id: string; name: string; category: string | null; importance: number }[];
  journalEntries: { id: string; title: string; updatedAt: string }[];
  relationships: {
    manual: { relatedFontId: string; relationshipType: string; notes: string | null }[];
    computedSimilar: { fontId: string; fileName: string; score: number; reasons: string[] }[];
  };
  usedIn: {
    comparisons: { id: string; name: string }[];
    collections: { id: string; name: string }[];
    brandSystems: { id: string; name: string }[];
    moodboards: { id: string; name: string }[];
  };
}

const MEASUREMENT_LABELS: Record<string, string> = {
  capHeight: "Cap height",
  xHeight: "x-height",
  ascender: "Ascender",
  descender: "Descender",
  averageAdvanceWidth: "Avg. advance width",
  isSerif: "Serif",
  blackPercentage: "Black percentage",
  whiteSpaceRatio: "White space ratio",
  roundness: "Roundness",
  strokeContrast: "Stroke contrast",
  counterSize: "Counter size",
};

function UsageSection({
  icon,
  label,
  items,
}: {
  icon: typeof faTableColumns;
  label: string;
  items: { id: string; name: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex items-start gap-2">
      <FontAwesomeIcon icon={icon} className="mt-0.5 w-3 text-ink-muted" />
      <div>
        <p className="text-[10px] uppercase tracking-wide text-ink-muted">{label}</p>
        <p className="text-[12px] text-ink">{items.map((i) => i.name).join(", ")}</p>
      </div>
    </div>
  );
}

/** How many fonts the list asks for. A library can hold tens of thousands; the rest is reached by searching. */
const PAGE_SIZE = 200;

/** `active` is false while another workspace is showing (the app keeps every workspace mounted). */
export function KnowledgeBase({ active = true }: { active?: boolean }) {
  const [fontOptions, setFontOptions] = useState<FontOption[]>([]);
  const [totalFonts, setTotalFonts] = useState(0);
  const [queryText, setQueryText] = useState("");
  const [query, setQuery] = useState("");
  const [selectedFontId, setSelectedFontId] = useState<string | null>(null);
  const [profile, setProfile] = useState<FontProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRequest = useRef(0);
  const selectedRef = useRef<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(queryText.trim()), 250);
    return () => clearTimeout(t);
  }, [queryText]);

  /** Only the NEWEST list request may show its answer, however late an older one arrives. */
  const loadFonts = useCallback(async (q: string) => {
    const mine = ++listRequest.current;
    try {
      const r = await callCore<{ fonts: FontOption[]; total: number }>("font.list", q ? { query: q, limit: PAGE_SIZE } : { limit: PAGE_SIZE });
      if (mine !== listRequest.current) return;
      setFontOptions(r.fonts);
      setTotalFonts(r.total ?? r.fonts.length);
      setError(null);
      if (!q && r.fonts.length > 0) setSelectedFontId((prev) => prev ?? r.fonts[0].id);
    } catch (err) {
      if (mine === listRequest.current) setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void loadFonts(query);
  }, [query, loadFonts]);

  // Opened before anything was scanned? The fonts must appear when the library is filled - not after a restart.
  useEffect(() => {
    const unlisten = onCoreEvent("application.started", () => loadFonts(query));
    return () => {
      unlisten.then((f) => f());
    };
  }, [query, loadFonts]);
  useOnActivate(active, () => void loadFonts(query));

  const loadProfile = useCallback(async (fontId: string) => {
    try {
      const result = await callCore<FontProfile>("knowledge.getFontProfile", { fontId });
      if (selectedRef.current === fontId) setProfile(result);
    } catch (err) {
      if (selectedRef.current === fontId) {
        setProfile(null);
        setError(describeError(err));
      }
    }
  }, []);

  useEffect(() => {
    selectedRef.current = selectedFontId;
    setProfile(null); // never keep showing the previous font's profile under the new one
    if (selectedFontId) void loadProfile(selectedFontId);
  }, [selectedFontId, loadProfile]);

  const errorBanner = error && (
    <p role="alert" className="mx-auto mb-4 max-w-2xl rounded-md border border-danger/30 bg-danger/10 p-2.5 text-[12px] text-danger">
      {error}
    </p>
  );

  if (fontOptions.length === 0 && !query) {
    return (
      <>
        {errorBanner && <div className="px-6 pt-6">{errorBanner}</div>}
        <EmptyState
          icon={faDatabase}
          title="Knowledge Base"
          description="Scan a library first - this workspace shows everything Tyleax has learned about a font as you use it across the rest of the app."
        />
      </>
    );
  }

  return (
    <div className="flex h-full">
      <div className="flex w-56 shrink-0 flex-col border-r border-hairline">
        <div className="border-b border-hairline px-3 py-2.5">
          <h2 className="text-[12px] font-semibold text-ink">Fonts</h2>
          <div className="relative mt-2">
            <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-2 top-1/2 -translate-y-1/2 text-[9px] text-ink-muted" />
            <input
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search fonts…"
              className="w-full rounded border border-hairline bg-base py-1 pl-6 pr-2 text-[11px] text-ink outline-none focus:border-accent"
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {fontOptions.length === 0 && (
            <p className="px-3 py-3 text-[11px] text-ink-muted">No fonts match “{query}”.</p>
          )}
          {fontOptions.map((f) => (
            <button
              key={f.id}
              onClick={() => setSelectedFontId(f.id)}
              className={`block w-full truncate px-3 py-2 text-left text-[12px] ${
                f.id === selectedFontId ? "bg-elevated text-ink" : "text-ink-muted hover:bg-elevated/50"
              }`}
            >
              {f.fileName}
            </button>
          ))}
          {totalFonts > fontOptions.length && (
            <p className="px-3 py-2 text-[10px] text-ink-muted">
              Showing the first {fontOptions.length.toLocaleString()} of {totalFonts.toLocaleString()} - search to narrow it down.
            </p>
          )}
        </div>
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto px-6 py-6">
        {errorBanner}
        {!profile ? (
          <EmptyState icon={faDatabase} title="Select a font" description="Choose a font from the list to see its profile." />
        ) : (
          <div className="mx-auto max-w-2xl space-y-5">
            <header>
              <h1 className="text-lg font-semibold text-ink">{profile.fileName}</h1>
              <p className="mt-1 text-[12px] text-ink-muted">
                First imported {new Date(profile.firstImported).toLocaleDateString()}
                {profile.lastIndexed && ` · last indexed ${new Date(profile.lastIndexed).toLocaleDateString()}`}
              </p>
            </header>

            {/* Font DNA */}
            <section className="rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <FontAwesomeIcon icon={faDna} className="text-accent" />
                Font DNA
              </h2>
              {Object.keys(profile.dna.computedMeasurements).length === 0 ? (
                <p className="text-[12px] text-ink-muted">
                  Not analyzed yet - run "Compute measurements" from Font Manager.
                </p>
              ) : (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12px] sm:grid-cols-3">
                  {Object.entries(profile.dna.computedMeasurements).map(([key, value]) => (
                    <div key={key} className="flex justify-between gap-2">
                      <dt className="text-ink-muted">{MEASUREMENT_LABELS[key] ?? key}</dt>
                      <dd className="text-ink">{String(value ?? "-")}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {profile.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-hairline pt-3">
                  {profile.tags.map((tag) => (
                    <span key={tag.id} className="rounded-full bg-elevated px-2.5 py-1 text-[11px] text-ink">
                      {tag.category ? `${tag.category}: ${tag.name}` : tag.name}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* Journal entries */}
            <section className="rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <FontAwesomeIcon icon={faBookOpen} className="text-accent" />
                Journal entries
              </h2>
              {profile.journalEntries.length === 0 ? (
                <p className="text-[12px] text-ink-muted">
                  No linked entries yet - link one from the Typography Journal.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {profile.journalEntries.map((entry) => (
                    <li key={entry.id} className="flex justify-between text-[12px]">
                      <span className="text-ink">{entry.title}</span>
                      <span className="text-ink-muted">{new Date(entry.updatedAt).toLocaleDateString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Relationships */}
            <section className="rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-ink">
                <FontAwesomeIcon icon={faLink} className="text-accent" />
                Relationships
              </h2>
              {profile.relationships.manual.length === 0 && profile.relationships.computedSimilar.length === 0 ? (
                <p className="text-[12px] text-ink-muted">No relationships recorded yet.</p>
              ) : (
                <>
                  {profile.relationships.manual.map((rel, i) => (
                    <div key={i} className="mb-1.5 text-[12px]">
                      <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] uppercase text-ink-muted">
                        {rel.relationshipType.replace("_", " ")}
                      </span>{" "}
                      <span className="text-ink">{rel.notes ?? "-"}</span>
                    </div>
                  ))}
                  {profile.relationships.computedSimilar.length > 0 && (
                    <div className="mt-2 border-t border-hairline pt-2">
                      <p className="mb-1.5 text-[10px] uppercase tracking-wide text-ink-muted">Computed similar</p>
                      {profile.relationships.computedSimilar.map((sim) => (
                        <div key={sim.fontId} className="flex justify-between text-[12px]">
                          <span className="text-ink">{sim.fileName}</span>
                          <span className="text-ink-muted">{sim.score}%</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </section>

            {/* Used in */}
            <section className="rounded-lg border border-hairline bg-surface p-5">
              <h2 className="mb-3 text-[13px] font-semibold text-ink">Used in</h2>
              <div className="space-y-2.5">
                <UsageSection icon={faTableColumns} label="Comparisons" items={profile.usedIn.comparisons} />
                <UsageSection icon={faLayerGroup} label="Collections" items={profile.usedIn.collections} />
                <UsageSection icon={faPalette} label="Brand systems" items={profile.usedIn.brandSystems} />
                <UsageSection icon={faImages} label="Moodboards" items={profile.usedIn.moodboards} />
                {Object.values(profile.usedIn).every((arr) => arr.length === 0) && (
                  <p className="text-[12px] text-ink-muted">Not used anywhere yet.</p>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
