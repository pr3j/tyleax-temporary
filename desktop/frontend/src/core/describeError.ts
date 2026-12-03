import { CoreCallError } from "./client";

/** What to show for a failed call: the specific reason, not just the generic
 * headline ("…received invalid parameters"), and never nothing at all for an
 * error that isn't a CoreCallError. */
export function describeError(err: unknown): string {
  if (err instanceof CoreCallError) {
    const detail = [err.reason, err.suggestion].filter(Boolean).join(" ");
    return detail ? `${err.message} ${detail}` : err.message;
  }
  return err instanceof Error && err.message ? err.message : "Something went wrong. Check Job Monitor or data/logs/core.log.";
}
