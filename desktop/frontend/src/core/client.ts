/**
 * The frontend's only door to the core engine. Every RPC method the
 * Python core registers (see core/engine/methods/) gets called through
 * `callCore`, which wraps the single generic `core_call` Tauri command -
 * new core methods never require a matching Rust or TS change.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { toTauriEventName } from "./eventName";

export interface CoreErrorShape {
  code: string;
  message: string;
  reason: string;
  suggestion: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

/** Thrown by callCore; carries the full error-philosophy shape from the core. */
export class CoreCallError extends Error {
  readonly code: string;
  readonly reason: string;
  readonly suggestion: string;
  readonly retryable: boolean;

  constructor(shape: CoreErrorShape) {
    super(shape.message);
    this.name = "CoreCallError";
    this.code = shape.code;
    this.reason = shape.reason;
    this.suggestion = shape.suggestion;
    this.retryable = shape.retryable;
  }
}

export async function callCore<T = unknown>(
  method: string,
  params?: Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>("core_call", { method, params: params ?? {} });
  } catch (err) {
    // Tauri serializes a Rust `Err(Value)` command result as the thrown
    // value itself, already shaped like CoreErrorShape by bridge.rs.
    if (isCoreErrorShape(err)) {
      throw new CoreCallError(err);
    }
    throw new CoreCallError({
      code: "frontend_unexpected",
      message: "Tyleax hit an unexpected problem talking to its core engine.",
      reason: String(err),
      suggestion: "Try again. If this keeps happening, restart Tyleax.",
      retryable: true,
    });
  }
}

function isCoreErrorShape(value: unknown): value is CoreErrorShape {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    "retryable" in value
  );
}

/** Subscribes to an unsolicited event pushed from the core (e.g. job progress). */
export function onCoreEvent<T = unknown>(
  event: string,
  handler: (data: T) => void,
): Promise<UnlistenFn> {
  // The core says `job.progress`; Tauri only allows a name like `job:progress` (see eventName.ts).
  return listen<T>(toTauriEventName(event), (e) => handler(e.payload));
}
