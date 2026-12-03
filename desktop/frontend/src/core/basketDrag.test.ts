import { describe, it, expect } from "vitest";
import { isBasketDrag, parseBasketDrag, BASKET_FONTS_MIME, basketFontMime } from "./basketDrag";

/** Minimal DataTransfer stand-in - jsdom does not implement one. */
function fakeDataTransfer(data: Record<string, string>) {
  return {
    types: Object.keys(data),
    getData: (type: string) => data[type] ?? "",
    dropEffect: "none",
  } as unknown as DataTransfer;
}

const item = {
  fontId: "f1",
  fileName: "Roboto.ttf",
  styleName: "Regular",
  weight: 400,
  isItalic: false,
  isVariable: false,
  format: "ttf",
  activatedAt: null,
  addedAt: "2026-01-01T00:00:00Z",
};

describe("basket drag payload", () => {
  it("recognises a Font Manager drag from its type list alone", () => {
    const dt = fakeDataTransfer({ [BASKET_FONTS_MIME]: JSON.stringify({ fontIds: ["f1"], items: [item] }) });
    expect(isBasketDrag(dt)).toBe(true);
    expect(isBasketDrag(fakeDataTransfer({ "text/plain": "x" }))).toBe(false);
  });

  it("reads the font name and metadata straight from the drop", () => {
    const dt = fakeDataTransfer({ [BASKET_FONTS_MIME]: JSON.stringify({ fontIds: ["f1"], items: [item] }) });
    const [parsed] = parseBasketDrag(dt);
    expect(parsed.fontId).toBe("f1");
    expect(parsed.fileName).toBe("Roboto.ttf");
    expect(parsed.styleName).toBe("Regular");
  });

  it("falls back to the per-font types when the main payload only lists ids", () => {
    const { addedAt: _addedAt, fontId: _fontId, ...meta } = item;
    const dt = fakeDataTransfer({
      [BASKET_FONTS_MIME]: JSON.stringify({ fontIds: ["f1"] }),
      [basketFontMime("f1")]: JSON.stringify(meta),
    });
    const [parsed] = parseBasketDrag(dt);
    expect(parsed.fileName).toBe("Roboto.ttf");
  });

  it("ignores drags that are not ours", () => {
    expect(parseBasketDrag(fakeDataTransfer({ "text/plain": "hello" }))).toEqual([]);
  });
});
