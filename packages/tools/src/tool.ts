import type { Workspace } from "@waoss/workspace";
import type { z } from "zod";

/** What a tool can do to your machine. Each level has its own permission rule. */
export type Permission = "read" | "write" | "execute";

export interface ToolContext {
  workspace: Workspace;
  /** Aborts on cancellation or when the tool's timeout passes. Long-running handlers must honour it. */
  signal: AbortSignal;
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
}

/** Only here so TypeScript can infer the input and output types from the schemas. */
export function defineTool<Input, Output>(tool: Tool<Input, Output>): Tool<Input, Output> {
  return tool;
}
