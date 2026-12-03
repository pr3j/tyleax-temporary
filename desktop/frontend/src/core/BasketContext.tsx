import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useSettings, getSetting } from "./useSettings";

/**
 * Baskets are temporary per-project font collections that live in the
 * left sidebar. They persist (in the settings KV store) until the user
 * deletes them - deliberately outside the font database, because a
 * basket outlives rescans and even library removal.
 */

export interface BasketFontItem {
  fontId: string;
  fileName: string;
  styleName: string | null;
  weight: number;
  isItalic: boolean;
  isVariable: boolean;
  format: string;
  activatedAt: string | null;
  addedAt: string;
}

export interface Basket {
  id: string;
  name: string;
  fonts: BasketFontItem[];
  createdAt: string;
}

interface BasketContextValue {
  baskets: Basket[];
  activeBasketId: string | null;
  /** The currently visible basket (or null before any basket exists). */
  activeBasket: Basket | null;
  setActiveBasketId: (id: string) => void;
  createBasket: (name: string) => Basket | null;
  renameBasket: (id: string, name: string) => void;
  deleteBasket: (id: string) => void;
  deleteAllBaskets: () => void;
  addFonts: (items: BasketFontItem[], basketId?: string) => void;
  removeFont: (fontId: string, basketId?: string) => void;
  clearBasket: (basketId?: string) => void;
  updateFontActivation: (fontId: string, activatedAt: string | null) => void;
}

const BasketContext = createContext<BasketContextValue | null>(null);

export function BasketProvider({ children }: { children: ReactNode }) {
  // `fromCore`, not `loaded`: if the settings could not be read, "no baskets" must never be written back over the saved ones.
  const { settings, set: setSetting, fromCore } = useSettings();

  const [baskets, setBaskets] = useState<Basket[]>([]);
  const [activeBasketId, setActiveBasketIdState] = useState<string | null>(null);
  const hydrated = useRef(false);

  // Hydrate once from settings once they arrive.
  const raw = fromCore ? getSetting(settings, "ui.baskets", "[]") : "[]";
  useEffect(() => {
    if (!fromCore || hydrated.current) return;
    hydrated.current = true;
    try {
      const parsed = JSON.parse(raw) as Basket[];
      if (Array.isArray(parsed)) setBaskets(parsed);
    } catch {
      /* malformed basket data - start empty */
    }
    const active = getSetting(settings, "ui.baskets.activeId", "");
    setActiveBasketIdState(active || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromCore]);

  // Persist on every change (only after hydration so a fresh start
  // doesn't wipe existing baskets with the empty initial state).
  useEffect(() => {
    if (!hydrated.current) return;
    setSetting("ui.baskets", JSON.stringify(baskets));
    setSetting("ui.baskets.activeId", activeBasketId ?? "");
  }, [baskets, activeBasketId, setSetting]);

  const setActiveBasketId = useCallback((id: string) => setActiveBasketIdState(id), []);

  const createBasket = useCallback(
    (name: string): Basket | null => {
      const clean = name.trim();
      if (!clean) return null;
      const basket: Basket = {
        id: crypto.randomUUID(),
        name: clean,
        fonts: [],
        createdAt: new Date().toISOString(),
      };
      setBaskets((prev) => [...prev, basket]);
      setActiveBasketIdState(basket.id);
      return basket;
    },
    [],
  );

  const renameBasket = useCallback((id: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setBaskets((prev) => prev.map((b) => (b.id === id ? { ...b, name: clean } : b)));
  }, []);

  const deleteBasket = useCallback((id: string) => {
    setBaskets((prev) => prev.filter((b) => b.id !== id));
    setActiveBasketIdState((prevId) => {
      if (prevId !== id) return prevId;
      return null;
    });
  }, []);

  const deleteAllBaskets = useCallback(() => {
    setBaskets([]);
    setActiveBasketIdState(null);
  }, []);

  const addFonts = useCallback((items: BasketFontItem[], basketId?: string) => {
    const targetId = basketId ?? null;
    setBaskets((prev) => {
      if (targetId) {
        return prev.map((b) => {
          if (b.id !== targetId) return b;
          const known = new Set(b.fonts.map((f) => f.fontId));
          const fresh = items.filter((i) => !known.has(i.fontId));
          if (fresh.length === 0) return b;
          return { ...b, fonts: [...b.fonts, ...fresh] };
        });
      }
      const first = prev[0];
      if (!first) {
        // No basket yet - adding drags into the panel auto-creates one.
        const basket: Basket = {
          id: crypto.randomUUID(),
          name: "Basket",
          fonts: [...items],
          createdAt: new Date().toISOString(),
        };
        queueMicrotask(() => setActiveBasketIdState(basket.id));
        return [...prev, basket];
      }
      const known = new Set(first.fonts.map((f) => f.fontId));
      const fresh = items.filter((i) => !known.has(i.fontId));
      if (fresh.length === 0) return prev;
      const next = prev.map((b, i) => (i === 0 ? { ...b, fonts: [...b.fonts, ...fresh] } : b));
      return next;
    });
  }, []);

  const removeFont = useCallback((fontId: string, basketId?: string) => {
    const targetId = basketId ?? null;
    setBaskets((prev) =>
      prev.map((b) => {
        if (targetId && b.id !== targetId) return b;
        if (!targetId && b.id !== activeBasketId) return b;
        return { ...b, fonts: b.fonts.filter((f) => f.fontId !== fontId) };
      }),
    );
  }, [activeBasketId]);

  const clearBasket = useCallback((basketId?: string) => {
    const targetId = basketId ?? null;
    setBaskets((prev) =>
      prev.map((b) => {
        if (targetId && b.id !== targetId) return b;
        if (!targetId && b.id !== activeBasketId) return b;
        return { ...b, fonts: [] };
      }),
    );
  }, [activeBasketId]);

  const updateFontActivation = useCallback((fontId: string, activatedAt: string | null) => {
    setBaskets((prev) =>
      prev.map((b) => ({
        ...b,
        fonts: b.fonts.map((f) => (f.fontId === fontId ? { ...f, activatedAt } : f)),
      })),
    );
  }, []);

  const activeBasket = useMemo(
    () => baskets.find((b) => b.id === activeBasketId) ?? null,
    [baskets, activeBasketId],
  );

  const value: BasketContextValue = {
    baskets,
    activeBasketId,
    activeBasket,
    setActiveBasketId,
    createBasket,
    renameBasket,
    deleteBasket,
    deleteAllBaskets,
    addFonts,
    removeFont,
    clearBasket,
    updateFontActivation,
  };

  return <BasketContext.Provider value={value}>{children}</BasketContext.Provider>;
}

export function useBaskets(): BasketContextValue {
  const ctx = useContext(BasketContext);
  if (!ctx) throw new Error("useBaskets must be used within BasketProvider");
  return ctx;
}