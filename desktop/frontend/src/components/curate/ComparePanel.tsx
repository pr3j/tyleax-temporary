import { useEffect, useRef, useState } from "react";
import { callCore } from "../../core/client";
import { describeError } from "../../core/describeError";
import type { Decision, FamilyFont, QueueItem, Taxonomy } from "../../workspaces/Curate";
import { ENGLISH_PARAGRAPH, ENGLISH_SAMPLE, FaceText, closestToRegular, destinationOf } from "./curateParts";

const MAX_PICKS = 8;
const SEARCH_DELAY_MS = 250;

interface ReferenceDetail {
  id: string;
  name: string;
  fonts: FamilyFont[];
  decision: Decision | null;
}

/** The same lines in both columns, so the only thing that differs is the typeface. */
function Sample({ fontId, testId }: { fontId: string; testId: string }) {
  return (
    <FaceText fontId={fontId} testId={testId} className="space-y-1 text-ink">
      <p className="text-[26px] leading-tight">{ENGLISH_SAMPLE[0]}</p>
      <p className="text-[16px]">{ENGLISH_SAMPLE[2]}</p>
      <p className="pt-1 text-[13px] leading-relaxed text-ink-muted">{ENGLISH_PARAGRAPH}</p>
    </FaceText>
  );
}

/**
 * The family you are deciding about, side by side with one you already know - "does this belong with those?". Pick the
 * reference from the families you have already filed (shown at once) or search the whole library. The reference stays
 * chosen as you move from family to family, so each newcomer is judged against the same one.
 */
/** "01_Sans_Modern / B_Primary" for a decision, or null when there is none. */
function whereText(taxonomy: Taxonomy, decision: Decision | null): string | null {
  const text = destinationOf(taxonomy, decision, "");
  return text ? text.replace(/ \/ $/, "") : null;
}

export function ComparePanel({
  libraryId,
  current,
  taxonomy,
}: {
  libraryId: string;
  /** The family on screen (the left column); null while it loads. */
  current: { id: string; name: string; fonts: FamilyFont[] } | null;
  taxonomy: Taxonomy;
}) {
  const [query, setQuery] = useState("");
  const [picks, setPicks] = useState<QueueItem[]>([]);
  const [reference, setReference] = useState<ReferenceDetail | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSeq = useRef(0);
  const referenceSeq = useRef(0);
  const currentId = current?.id ?? null;

  // Nothing typed: the families already filed. Something typed: any family whose name matches.
  useEffect(() => {
    const mine = ++searchSeq.current;
    const timer = setTimeout(() => {
      callCore<{ items: QueueItem[] }>("curation.list", { libraryId, filter: query.trim() ? "all" : "decided", query: query.trim() })
        .then((r) => {
          if (mine !== searchSeq.current) return; // an older search finishing late must not replace a newer one
          setSearchError(null);
          setPicks(r.items.filter((i) => i.id !== currentId).slice(0, MAX_PICKS));
        })
        .catch((err) => {
          if (mine === searchSeq.current) setSearchError(describeError(err));
        });
    }, query ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [libraryId, query, currentId]);

  function choose(id: string) {
    const mine = ++referenceSeq.current;
    setReferenceError(null);
    callCore<ReferenceDetail>("curation.family", { familyId: id })
      .then((d) => {
        if (mine === referenceSeq.current) setReference(d);
      })
      .catch((err) => {
        if (mine !== referenceSeq.current) return;
        setReference(null);
        setReferenceError(`That family could not be loaded: ${describeError(err)}`);
      });
  }

  const left = current && current.fonts.length > 0 ? closestToRegular(current.fonts) : null;
  const right = reference && reference.fonts.length > 0 ? closestToRegular(reference.fonts) : null;

  return (
    <section className="space-y-3 rounded-lg border border-hairline bg-surface p-4" data-testid="compare-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-ink">Compare with…</h3>
        <input
          aria-label="Compare with family"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search families…"
          className="w-52 rounded border border-hairline bg-base px-2 py-1 text-[11.5px] text-ink outline-none focus:border-accent"
        />
      </div>

      <div>
        <p className="mb-1 text-[10.5px] uppercase tracking-wide text-ink-muted">{query.trim() ? "Matching families" : "Families you have already filed"}</p>
        {searchError && <p className="text-[11.5px] text-danger">{searchError}</p>}
        {picks.length === 0 && !searchError ? (
          <p className="text-[11.5px] text-ink-muted">{query.trim() ? "No family matches." : "Nothing is filed yet - search to compare with any family."}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {picks.map((item) => {
              const decision = item.status === "undecided" ? null : { status: item.status, categoryKey: item.categoryKey, tierKey: item.tierKey } as Decision;
              const where = whereText(taxonomy, decision);
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`compare-pick-${item.id}`}
                  aria-pressed={reference?.id === item.id}
                  onClick={() => choose(item.id)}
                  className={`rounded-md border px-2 py-1 text-left text-[11.5px] ${reference?.id === item.id ? "border-accent text-ink" : "border-hairline text-ink-muted hover:text-ink"}`}
                >
                  <span className="text-ink">{item.name}</span>
                  {where && <span className="ml-1.5 text-[10.5px]">{where}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {referenceError && <p role="alert" data-testid="compare-error" className="text-[11.5px] text-danger">{referenceError}</p>}

      {right && reference && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="min-w-0 rounded-md bg-base p-4">
            <p className="mb-2 text-[10.5px] uppercase tracking-wide text-ink-muted">This family · {current?.name}</p>
            {left ? <Sample fontId={left.id} testId="compare-current" /> : <p className="text-[12px] text-ink-muted">Loading…</p>}
          </div>
          <div className="min-w-0 rounded-md bg-base p-4">
            <p className="mb-2 text-[10.5px] uppercase tracking-wide text-ink-muted" data-testid="compare-reference-title">
              {reference.name}
              {` · ${whereText(taxonomy, reference.decision) ?? "not decided yet"}`}
            </p>
            <Sample fontId={right.id} testId="compare-reference" />
          </div>
        </div>
      )}
    </section>
  );
}
