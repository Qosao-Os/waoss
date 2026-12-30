import {
  abortable,
  redact,
  redactDeep,
  TimeoutError,
  toErrorInfo,
  WaossError,
  type ChangeRecorder,
  type ToolCall,
  type ToolOutcome,
  type ToolRuntime,
  type ToolSpec,
} from "@waoss/core";
import type { Workspace } from "@waoss/workspace";
import { z } from "zod";
import type { Permission, Tool } from "./tool.js";

export type PermissionRule = "allow" | "ask" | "deny";

export const DEFAULT_PERMISSIONS: Readonly<Record<Permission, PermissionRule>> = {
  read: "allow",
  write: "ask",
  delete: "ask",
  command: "ask",
  execute: "ask",
  git: "ask",
  publish: "ask",
};

const DEFAULT_TIMEOUT_MS = 30_000;

export interface ApprovalRequest {
  tool: string;
  permission: Permission;
  input: unknown;
  summary: string;
  signal: AbortSignal;
}

export type Approver = (request: ApprovalRequest) => Promise<boolean>;

export interface ToolRegistryOptions {
  workspace: Workspace;
  permissions?: Partial<Record<Permission, PermissionRule>>;
  /** Called for tools whose rule is "ask". Without it those calls are refused. */
  approve?: Approver;
  /** Exact values to strip from tool output, such as API keys. */
  secrets?: readonly string[];
  /** Told about file changes made by tools. */
  recorder?: ChangeRecorder;
}

export class ToolRegistry implements ToolRuntime {
  private readonly tools = new Map<string, Tool>();
  private readonly workspace: Workspace;
  private readonly rules: Record<Permission, PermissionRule>;
  private readonly approve: Approver | undefined;
  private readonly secrets: readonly string[];
  private readonly recorder: ChangeRecorder | undefined;

  constructor(options: ToolRegistryOptions) {
    this.workspace = options.workspace;
    this.rules = { ...DEFAULT_PERMISSIONS, ...options.permissions };
    this.approve = options.approve;
    this.secrets = options.secrets ?? [];
    this.recorder = options.recorder;
  }

  register(...tools: Tool[]): this {
    for (const tool of tools) {
      if (!/^[\w-]{1,64}$/.test(tool.name)) {
        throw new WaossError("invalid_tool", `"${tool.name}" is not a valid tool name.`);
      }
      if (this.tools.has(tool.name)) {
        throw new WaossError("duplicate_tool", `A tool called "${tool.name}" already exists.`);
      }
      this.tools.set(tool.name, tool);
    }
    return this;
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  ruleFor(permission: Permission): PermissionRule {
    return this.rules[permission];
  }

  /** Tools that could never run are not offered to the model. */
  specs(): ToolSpec[] {
    const usable = (tool: Tool) => {
      const rule = this.rules[tool.permission];
      if (rule === "allow") return true;
      return rule === "ask" && (this.approve !== undefined || tool.preapproved !== undefined);
    };
    return this.list().filter(usable).map(toSpec);
  }

  async run(call: ToolCall, { signal }: { signal: AbortSignal }): Promise<ToolOutcome> {
    signal.throwIfAborted();
    const tool = this.tools.get(call.name);
    if (!tool) return failure("unknown_tool", `There is no tool called "${call.name}".`);

    const rule = this.rules[tool.permission];
    if (rule === "deny") return failure("permission_denied", `${tool.name} is not allowed here.`);

    try {
      const input = parseInput(tool, call.arguments);
      const context = { workspace: this.workspace, signal };
      const preapproved = tool.preapproved?.(input, context) === true;
      if (rule === "ask" && !preapproved && !(await this.askApproval(tool, input, signal))) {
        return failure("permission_denied", `${tool.name} was not approved.`);
      }
      const output = await this.execute(tool, input, signal);
      return { ok: true, output: redactDeep(output, this.secrets) };
    } catch (error) {
      signal.throwIfAborted();
      const info = toErrorInfo(error);
      return failure(info.code, redact(info.message, this.secrets));
    }
  }

  private async askApproval(tool: Tool, input: unknown, signal: AbortSignal): Promise<boolean> {
    if (!this.approve) return false;
    const context = { workspace: this.workspace, signal };
    const summary = tool.describe
      ? await tool.describe(input, context)
      : `${tool.name} ${JSON.stringify(input)}`;
    const request = { tool: tool.name, permission: tool.permission, input, summary, signal };
    return (await abortable(this.approve(request), signal)) === true;
  }

  private async execute(tool: Tool, input: unknown, signal: AbortSignal): Promise<unknown> {
    const timeoutMs = tool.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort(new TimeoutError(`${tool.name} took longer than ${timeoutMs} ms.`));
    }, timeoutMs);
    const combined = AbortSignal.any([signal, timeout.signal]);

    try {
      const context = { workspace: this.workspace, signal: combined, recorder: this.recorder };
      const output = await abortable(tool.handler(input, context), combined);
      if (!tool.output) return output;
      const checked = tool.output.safeParse(output);
      if (!checked.success) {
        const issues = z.prettifyError(checked.error);
        throw new WaossError("invalid_output", `${tool.name} returned a bad result:\n${issues}`);
      }
      return checked.data;
    } finally {
      clearTimeout(timer);
    }
  }
}

function failure(code: string, message: string): ToolOutcome {
  return { ok: false, error: { code, message } };
}

function parseInput(tool: Tool, raw: string): unknown {
  let json: unknown;
  try {
    // Some models send nothing at all for a tool without arguments.
    json = JSON.parse(raw.trim() || "{}");
  } catch {
    throw new WaossError("invalid_arguments", "The arguments are not valid JSON.");
  }
  const parsed = tool.input.safeParse(json);
  if (!parsed.success) {
    throw new WaossError("invalid_arguments", z.prettifyError(parsed.error));
  }
  return parsed.data;
}

function toSpec(tool: Tool): ToolSpec {
  const parameters: Record<string, unknown> = { ...z.toJSONSchema(tool.input, { io: "input" }) };
  delete parameters["$schema"];
  return { name: tool.name, description: tool.description, parameters };
}
