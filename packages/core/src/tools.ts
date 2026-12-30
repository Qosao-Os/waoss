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

/** One file as it was before a tool touched it, and as the tool left it. null means absent. */
export interface FileChange {
  /** Relative to the project root, with "/" separators. */
  path: string;
  before: string | null;
  after: string | null;
  /** Permission bits of a removed file, so that restoring keeps it executable. */
  mode?: number;
}

/** One entry per file: how it was before the first change and after the last. */
export function mergeChanges(changes: readonly FileChange[]): FileChange[] {
  const files = new Map<string, FileChange>();
  for (const change of changes) {
    const first = files.get(change.path);
    files.set(change.path, first ? { ...first, after: change.after } : change);
  }
  return [...files.values()];
}

/** Told about every change before it happens, so that it can be undone. */
export interface ChangeRecorder {
  record(change: FileChange): Promise<void>;
}
