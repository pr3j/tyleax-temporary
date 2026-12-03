import {
  TYLEAX_MARK_PATH,
  TYLEAX_MARK_VIEWBOX_HEIGHT,
  TYLEAX_MARK_VIEWBOX_WIDTH,
} from "../../core/tyleaxMark";

/**
 * The tyleax.svg mark as an inline SVG. No background is ever painted -
 * the path is the only thing drawn, filled with currentColor, so the
 * sidebar logo takes the active theme's accent with zero extra wiring.
 */
export function TyleaxMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox={`0 0 ${TYLEAX_MARK_VIEWBOX_WIDTH} ${TYLEAX_MARK_VIEWBOX_HEIGHT}`}
      className={className}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={TYLEAX_MARK_PATH} />
    </svg>
  );
}
