import { describe, it, expect } from "vitest";
import { toTauriEventName } from "./eventName";

// The same cases as the Rust unit tests in src-tauri/src/bridge.rs - the two implementations must agree.
describe("toTauriEventName", () => {
  it("turns the core's dots into colons", () => {
    expect(toTauriEventName("job.progress")).toBe("job:progress");
    expect(toTauriEventName("core.ready")).toBe("core:ready");
    expect(toTauriEventName("classification.tagDeleted")).toBe("classification:tagDeleted");
  });
  it("leaves already-legal names alone", () => {
    expect(toTauriEventName("core:disconnected")).toBe("core:disconnected");
    expect(toTauriEventName("a-b/c_d")).toBe("a-b/c_d");
  });
  it("turns any other illegal character into an underscore", () => {
    expect(toTauriEventName("a b$c")).toBe("a_b_c");
  });
  it("only ever produces characters Tauri accepts", () => {
    for (const n of ["job.progress", "x.y.z", "weird name!", "é.ü", "a..b"]) expect(toTauriEventName(n)).toMatch(/^[\p{L}\p{N}\-/:_]+$/u);
  });
});
