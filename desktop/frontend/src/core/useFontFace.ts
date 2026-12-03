import { useEffect, useState } from "react";
import { callCore } from "./client";

/** Most fonts kept registered at once. Each is the whole font file in memory; a browse through thousands of fonts
 * (Curate, the Font Manager) would otherwise grow memory without limit. The least recently used are released first
 * and simply load again if they are needed later. */
export const MAX_LOADED_FACES = 150;

interface Registered {
  family: string;
  face: FontFace;
}

/** fontId -> loaded face. Insertion order is recency order: the first entry is the least recently used. */
const registered = new Map<string, Registered>();
/** fontId -> a load that is in progress (so several previews of one font share one request). */
const loading = new Map<string, Promise<string>>();

function touch(fontId: string): Registered | undefined {
  const entry = registered.get(fontId);
  if (entry) {
    registered.delete(fontId);
    registered.set(fontId, entry);
  }
  return entry;
}

function evictOldest() {
  while (registered.size > MAX_LOADED_FACES) {
    const oldest = registered.keys().next().value as string;
    const entry = registered.get(oldest)!;
    document.fonts.delete(entry.face);
    registered.delete(oldest);
  }
}

async function loadFace(fontId: string): Promise<string> {
  const result = await callCore<{ dataUri: string }>("font.getFontFace", { id: fontId });
  const family = `tyleax-font-${fontId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const face = new FontFace(family, `url(${result.dataUri})`);
  await face.load();
  document.fonts.add(face);
  registered.set(fontId, { family, face });
  evictOldest();
  return family;
}

/** For tests only: forget everything loaded so far. */
export function __resetFontFaceCacheForTests() {
  registered.clear();
  loading.clear();
}

/**
 * Loads a font's actual bytes (via font.getFontFace) and registers it as a CSS @font-face, so previews can render
 * live, instantly-adjustable text - a static preview image can't support real-time size/color/spacing changes.
 *
 * - A font already loaded this session is returned at once (no re-fetch, no loading flash); loads in progress are shared.
 * - A FAILED load is not remembered: asking again tries again (the core may simply have been busy or still starting).
 *   `failed` tells the caller, so a preview can say it is showing a fallback font instead of passing it off as the real one.
 * - At most MAX_LOADED_FACES stay registered; see above.
 */
export function useFontFace(fontId: string | null): { fontFamily: string | null; loading: boolean; failed: boolean } {
  const [fontFamily, setFontFamily] = useState<string | null>(fontId ? touch(fontId)?.family ?? null : null);
  const [isLoading, setIsLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!fontId) {
      setFontFamily(null);
      setIsLoading(false);
      return;
    }

    const cached = touch(fontId);
    if (cached) {
      setFontFamily(cached.family);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setFontFamily(null); // never show the previous font's name while this one loads
    setIsLoading(true);

    let promise = loading.get(fontId);
    if (!promise) {
      promise = loadFace(fontId);
      loading.set(fontId, promise);
      const forget = () => loading.delete(fontId);
      promise.then(forget, forget);
    }

    promise
      .then((family) => {
        if (!cancelled) setFontFamily(family);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fontId]);

  return { fontFamily, loading: isLoading, failed };
}
