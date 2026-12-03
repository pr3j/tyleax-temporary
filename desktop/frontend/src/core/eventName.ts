/**
 * Tauri only accepts letters, digits and `- / : _` in an event name (an `emit` with anything else returns
 * `IllegalEventName`; a `listen` is refused). The core's events are named like `job.progress`, so the Rust bridge
 * (`tauri_event_name` in `src-tauri/src/bridge.rs`) and this function turn each into the same legal name:
 * `.` becomes `:`, any other illegal character becomes `_`. THE TWO MUST AGREE - change both or neither.
 */
export function toTauriEventName(coreEvent: string): string {
  let out = "";
  for (const ch of coreEvent) {
    if (ch === ".") out += ":";
    else if (/^[\p{L}\p{N}\-/:_]$/u.test(ch)) out += ch;
    else out += "_";
  }
  return out;
}
