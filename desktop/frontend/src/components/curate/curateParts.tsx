import { useFontFace } from "../../core/useFontFace";
import type { Decision, FamilyFont, Taxonomy } from "../../workspaces/Curate";

// FontFlow's own sample texts (its config.yaml).
export const ENGLISH_SAMPLE = [
  "The Quick Brown Fox Jumps Over The Lazy Dog",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789 !@#$%^&*()",
];
export const ENGLISH_PARAGRAPH =
  "Professional typography requires attention to detail and an understanding of how type performs across various contexts. Great typefaces balance form and function.";

/** The text a family with this decision is filed under, e.g. "01_Sans_Modern / B_Primary / Roboto". */
export function destinationOf(taxonomy: Taxonomy | null, decision: Decision | null, familyName: string): string | null {
  if (!taxonomy || !decision) return null;
  if (decision.status === "uncertain") return `${taxonomy.uncertainFolder} / ${familyName}`;
  const category = taxonomy.categories.find((c) => c.key === decision.categoryKey);
  if (!category) return null;
  const tier = decision.tierKey ? taxonomy.tiers.find((t) => t.key === decision.tierKey) : null;
  return [category.folder, tier?.folder, familyName].filter(Boolean).join(" / ");
}


export function closestToRegular(fonts: FamilyFont[]): FamilyFont {
  const upright = fonts.filter((f) => !f.isItalic);
  const pool = upright.length > 0 ? upright : fonts;
  return pool.reduce((best, f) => (Math.abs(f.weight - 400) < Math.abs(best.weight - 400) ? f : best), pool[0]);
}


/** Text drawn in one specific font style (loaded from the file's own bytes). */
export function FaceText({
  fontId,
  className = "",
  style,
  dir,
  testId,
  children,
}: {
  fontId: string;
  className?: string;
  style?: React.CSSProperties;
  dir?: "rtl" | "ltr";
  testId?: string;
  children: React.ReactNode;
}) {
  const { fontFamily, loading, failed } = useFontFace(fontId);
  return (
    <>
    <div
      data-testid={testId}
      data-font-family={fontFamily ?? ""}
      dir={dir}
      className={`${className} ${loading && !fontFamily ? "opacity-40" : ""}`}
      style={{ ...style, fontFamily: fontFamily ? `"${fontFamily}", sans-serif` : undefined }}
    >
      {children}
    </div>
    {failed && (
      <p role="status" className="mt-1 text-[10px] text-warning">
        This style could not be loaded - the text above is a fallback font, not this one.
      </p>
    )}
    </>
  );
}

/** "1 file" / "3 files". */
export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}
