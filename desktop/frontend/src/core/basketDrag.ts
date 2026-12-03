import type { BasketFontItem } from "./BasketContext";

/**
 * The drag payload Font Manager puts on the dataTransfer, and the reader
 * the basket's drop targets use. Both ends share this module so the MIME
 * type can never drift out of sync.
 */
export const BASKET_FONTS_MIME = "application/x-tyleax-fonts";

/** Per-font metadata is also written under its own type for older readers. */
export const basketFontMime = (fontId: string) => `application/x-tyleax-font:${fontId}`;

interface BasketDragPayload {
  fontIds?: unknown;
  items?: unknown;
}

function toBasketItem(raw: Partial<BasketFontItem> | undefined, fontId: string): BasketFontItem {
  return {
    fontId,
    fileName: raw?.fileName || fontId.slice(0, 8),
    styleName: raw?.styleName ?? null,
    weight: typeof raw?.weight === "number" ? raw.weight : 400,
    isItalic: Boolean(raw?.isItalic),
    isVariable: Boolean(raw?.isVariable),
    format: raw?.format || "ttf",
    activatedAt: raw?.activatedAt ?? null,
    addedAt: new Date().toISOString(),
  };
}

/**
 * During dragover, reading data is forbidden by the browser - only the
 * list of types is visible. That is enough to know a Font Manager drag is
 * over the basket and to preventDefault so the drop is allowed.
 */
export function isBasketDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes(BASKET_FONTS_MIME);
}

/** Reads a finished drop into basket items. Empty array = not ours. */
export function parseBasketDrag(dataTransfer: DataTransfer): BasketFontItem[] {
  let payload: BasketDragPayload;
  try {
    payload = JSON.parse(dataTransfer.getData(BASKET_FONTS_MIME)) as BasketDragPayload;
  } catch {
    return [];
  }
  if (!payload || typeof payload !== "object") return [];

  if (Array.isArray(payload.items)) {
    return payload.items
      .filter((item): item is BasketFontItem => !!item && typeof item === "object" && typeof (item as BasketFontItem).fontId === "string")
      .map((item) => toBasketItem(item, item.fontId));
  }

  const ids = Array.isArray(payload.fontIds)
    ? payload.fontIds.filter((id): id is string => typeof id === "string")
    : [];
  return ids.map((fontId) => {
    let meta: Partial<BasketFontItem> | undefined;
    try {
      meta = JSON.parse(dataTransfer.getData(basketFontMime(fontId))) as Partial<BasketFontItem>;
    } catch {
      meta = undefined;
    }
    return toBasketItem(meta, fontId);
  });
}
