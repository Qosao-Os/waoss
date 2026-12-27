import path from "node:path";
import { Agent, CODING_INSTRUCTIONS } from "@waoss/agents";
import type { AgentLimits } from "@waoss/core";
import { createProvider, resolveSettings, type ProviderSettings } from "@waoss/providers";
import {
  createBuiltinTools,
  DEFAULT_PERMISSIONS,
  ToolRegistry,
  type Approver,
  type Permission,
  type PermissionRule,
} from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { loadConfig, type ProjectConfig } from "./config.js";
import type { CliIO } from "./io.js";

export interface GlobalFlags {
  cwd?: string;
  model?: string;
  baseUrl?: string;
  api?: string;
}

export interface AgentFlags extends GlobalFlags {
  allowWrite?: boolean;
  allowExecute?: boolean;
  readOnly?: boolean;
  maxIterations?: number;
  timeout?: number;
}

export interface Project {
  workspace: Workspace;
  config: ProjectConfig;
  hasConfig: boolean;
}

export function projectRoot(flags: GlobalFlags, io: CliIO): string {
  return path.resolve(io.cwd, flags.cwd ?? ".");
}

export async function openProject(flags: GlobalFlags, io: CliIO): Promise<Project> {
  const root = projectRoot(flags, io);
  const workspace = await Workspace.open({ root });
  const { config, found } = await loadConfig(workspace);
  // Reopened so that the project's own exclusions apply from here on.
  const scoped = config.exclude
    ? await Workspace.open({ root, exclude: config.exclude })
    : workspace;
  return { workspace: scoped, config, hasConfig: found };
}

/** Flags win over the environment, which wins over the project file. */
export function settingsFor(
  flags: GlobalFlags,
  config: ProjectConfig,
  env: NodeJS.ProcessEnv,
): ProviderSettings {
  return resolveSettings(env, {
    model: flags.model || env["WAOSS_MODEL"] || config.model,
    api: flags.api || env["WAOSS_API"] || config.api,
    baseUrl: flags.baseUrl,
  });
}

export function permissionsFor(
  flags: AgentFlags,
  config: ProjectConfig,
): Record<Permission, PermissionRule> {
  const rules: Record<Permission, PermissionRule> = {
    ...DEFAULT_PERMISSIONS,
    ...config.permissions,
  };
  // A flag skips the question. It does not overrule a "deny" written in the project.
  if (flags.allowWrite && rules.write === "ask") rules.write = "allow";
  if (flags.allowExecute && rules.execute === "ask") rules.execute = "allow";
  if (flags.readOnly) {
    rules.write = "deny";
    rules.execute = "deny";
  }
  return rules;
}

export function createRegistry(
  project: Project,
  flags: AgentFlags,
  io: CliIO,
  approve?: Approver,
): ToolRegistry {
  const { config, workspace } = project;
  const secrets = [io.env["OPENAI_API_KEY"], io.env["WAOSS_API_KEY"]].filter(
    (value): value is string => Boolean(value),
  );
  const permissions = permissionsFor(flags, config);
  const tests = config.testCommand && { command: config.testCommand, passEnv: config.testEnv };
  return new ToolRegistry({ workspace, approve, secrets, permissions }).register(
    ...createBuiltinTools({ env: io.env, tests }),
  );
}

export function createAgent(
  project: Project,
  flags: AgentFlags,
  io: CliIO,
  approve?: Approver,
): Agent {
  const limits: Partial<AgentLimits> = { ...project.config.limits };
  if (flags.maxIterations) limits.maxIterations = flags.maxIterations;
  if (flags.timeout) limits.timeoutMs = flags.timeout * 1000;

  return new Agent({
    provider: createProvider(settingsFor(flags, project.config, io.env)),
    tools: createRegistry(project, flags, io, approve),
    instructions: [CODING_INSTRUCTIONS, project.config.instructions].filter(Boolean).join("\n\n"),
    limits,
  });
}
