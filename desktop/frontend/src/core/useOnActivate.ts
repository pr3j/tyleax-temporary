import { useEffect, useRef } from "react";

/**
 * Runs `onActivate` each time `active` turns from false to true (not on first mount - the screen loads itself then).
 *
 * The app keeps every workspace mounted and only hides the inactive ones, so a screen never remounts when you come
 * back to it. Without this, something created on another screen (a template saved from Comparison Studio, a
 * comparison made from a template) would not appear until the app was restarted.
 */
export function useOnActivate(active: boolean, onActivate: () => void) {
  const was = useRef(active);
  const latest = useRef(onActivate);
  latest.current = onActivate;
  useEffect(() => {
    if (active && !was.current) latest.current();
    was.current = active;
  }, [active]);
}
