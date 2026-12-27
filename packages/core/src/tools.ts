import type { ErrorInfo } from "./errors.js";
import type { ToolCall } from "./messages.js";
import type { ToolSpec } from "./provider.js";

export type ToolOutcome = { ok: true; output: unknown } | { ok: false; error: ErrorInfo };

/** What the agent needs from a set of tools. ToolRegistry in @waoss/tools implements it. */
export interface ToolRuntime {
  /** The tools the model is told about. */
  specs(): ToolSpec[];
  /** Bad input and failing tools come back as outcomes. Only an aborted signal throws. */
  run(call: ToolCall, options: { signal: AbortSignal }): Promise<ToolOutcome>;
}
