import type { ChangeRecorder } from "@waoss/core";
import type { Workspace } from "@waoss/workspace";
import type { z } from "zod";

/**
 * What a tool can do. Each kind has its own permission rule, so that edits, deletions,
 * terminal commands, test runs, commits and publishing are approved separately.
 */
export type Permission = "read" | "write" | "delete" | "command" | "execute" | "git" | "publish";

export interface ToolContext {
  workspace: Workspace;
  /** Aborts on cancellation or when the tool's timeout passes. Long-running handlers must honour it. */
  signal: AbortSignal;
  /** Where file changes are logged for undo. */
  recorder?: ChangeRecorder;
}

export interface Tool<Input = unknown, Output = unknown> {
  /** Letters, digits, "_" and "-", up to 64 characters. */
  name: string;
  description: string;
  permission: Permission;
  /** Prefer z.strictObject so that misspelled arguments are rejected. */
  input: z.ZodType<Input>;
  output?: z.ZodType<Output>;
  timeoutMs?: number;
  /** Text shown to the person being asked to approve this call. */
  describe?(input: Input, context: ToolContext): string | Promise<string>;
  handler(input: Input, context: ToolContext): Promise<Output>;
  /** True for a call the user allowed in advance, so that "ask" does not prompt for it. */
  preapproved?(input: Input, context: ToolContext): boolean;
}

/** Only here so TypeScript can infer the input and output types from the schemas. */
export function defineTool<Input, Output>(tool: Tool<Input, Output>): Tool<Input, Output> {
  return tool;
}
