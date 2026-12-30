import path from "node:path";
import { Agent, CODING_INSTRUCTIONS } from "@waoss/agents";
import type { AgentLimits, ChangeRecorder } from "@waoss/core";
import {
  describeOverview,
  Journal,
  Memory,
  memoryPrompt,
  projectStateDir,
  scanProject,
  Sessions,
  stateHome,
} from "@waoss/memory";
import { createProvider, resolveSettings, type ProviderSettings } from "@waoss/providers";
import {
  createBuiltinTools,
  DEFAULT_PERMISSIONS,
  detectGitHubRepo,
  isTermux,
  PROVIDER_KEY_VARIABLES,
  ToolRegistry,
  type Approver,
  type GitHubRepo,
  type Permission,
  type PermissionRule,
} from "@waoss/tools";
import { isInside, Workspace } from "@waoss/workspace";
import { loadConfig, type ProjectConfig } from "./config.js";
import type { CliIO } from "./io.js";
import { loadUserConfig, type UserConfig } from "./user-config.js";

export interface GlobalFlags {
  cwd?: string;
  model?: string;
  provider?: string;
  baseUrl?: string;
  api?: string;
  sandboxImage?: string;
  lite?: boolean;
}

export interface AgentFlags extends GlobalFlags {
  allowWrite?: boolean;
  allowDelete?: boolean;
  allowExecute?: boolean;
  allowCommand?: string[];
  allowGit?: boolean;
  readOnly?: boolean;
  maxIterations?: number;
  timeout?: number;
  /** false after --no-test. */
  test?: boolean;
  review?: boolean;
  continue?: boolean;
}

export interface Project {
  workspace: Workspace;
  config: ProjectConfig;
  hasConfig: boolean;
  user: UserConfig;
  /** Where this project's history, memory and sessions live. */
  journal: Journal;
  memory: Memory;
  sessions: Sessions;
  github: GitHubRepo | undefined;
}

/** Smaller requests and fewer steps, for phones and other small machines. */
export const LITE_LIMITS: Partial<AgentLimits> = { maxContextChars: 120_000, maxIterations: 20 };

export function projectRoot(flags: GlobalFlags, io: CliIO): string {
  return path.resolve(io.cwd, flags.cwd ?? ".");
}

export async function openProject(flags: GlobalFlags, io: CliIO): Promise<Project> {
  const root = projectRoot(flags, io);
  let workspace = await Workspace.open({ root });
  const { config, found } = await loadConfig(workspace);
  const user = await loadUserConfig(io.env);

  // Reopened so that the project's own exclusions apply from here on. WAOSS's own
  // files are excluded too, in case WAOSS_HOME points inside the project.
  const exclude = [...(config.exclude ?? [])];
  const home = stateHome(io.env);
  if (home !== workspace.root && isInside(workspace.root, home)) {
    exclude.push(path.relative(workspace.root, home).split(path.sep).join("/"));
  }
  if (exclude.length > 0) workspace = await Workspace.open({ root, exclude });

  const state = projectStateDir(io.env, workspace.root);
  return {
    workspace,
    config,
    hasConfig: found,
    user,
    journal: new Journal(path.join(state, "changes")),
    memory: new Memory(path.join(state, "memory.json")),
    sessions: new Sessions(path.join(state, "sessions")),
    github: await detectGitHubRepo(workspace, io.env),
  };
}

/**
 * Flags win over the environment, which wins over your own settings, which win
 * over the project file. A project file can never choose where requests go.
 */
export function settingsFor(
  flags: GlobalFlags,
  project: Pick<Project, "config" | "user">,
  env: NodeJS.ProcessEnv,
): ProviderSettings {
  const { config, user } = project;
  const named = flags.provider || (flags.baseUrl ? undefined : env["WAOSS_PROVIDER"]);
  const elsewhere =
    Boolean(flags.provider || flags.baseUrl) ||
    Boolean(env["WAOSS_PROVIDER"] || env["WAOSS_BASE_URL"]);
  // A saved model belongs to the saved service, so it does not follow you to another one.
  const sameAsSaved = named !== undefined && named === user.provider && !user.baseUrl;
  const saved: UserConfig = !elsewhere || sameAsSaved ? user : {};

  const provider = flags.provider || saved.provider;
  const projectApi = provider || env["WAOSS_PROVIDER"] ? undefined : config.api;
  return resolveSettings(env, {
    provider,
    baseUrl: flags.baseUrl || (flags.provider ? undefined : saved.baseUrl),
    model: flags.model || env["WAOSS_MODEL"] || saved.model || config.model,
    api: flags.api || (flags.provider ? undefined : env["WAOSS_API"]) || saved.api || projectApi,
  });
}

export function isLite(flags: GlobalFlags, user: UserConfig, env: NodeJS.ProcessEnv): boolean {
  if (flags.lite !== undefined) return flags.lite;
  if (env["WAOSS_LITE"] === "1") return true;
  if (env["WAOSS_LITE"] === "0") return false;
  return user.lite ?? isTermux(env);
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
  const granted: [boolean | undefined, Permission[]][] = [
    [flags.allowWrite, ["write"]],
    [flags.allowDelete, ["delete"]],
    [flags.allowExecute, ["execute"]],
    [flags.allowGit, ["git"]],
  ];
  for (const [flag, permissions] of granted) {
    for (const permission of permissions) {
      if (flag && rules[permission] === "ask") rules[permission] = "allow";
    }
  }
  if (flags.readOnly) {
    for (const permission of Object.keys(rules) as Permission[]) {
      if (permission !== "read") rules[permission] = "deny";
    }
  }
  return rules;
}

export function secretsFrom(env: NodeJS.ProcessEnv): string[] {
  return PROVIDER_KEY_VARIABLES.map((name) => env[name]).filter((value): value is string =>
    Boolean(value),
  );
}

export interface RegistryOptions {
  approve?: Approver;
  recorder?: ChangeRecorder;
}

export function createRegistry(
  project: Project,
  flags: AgentFlags,
  io: CliIO,
  options: RegistryOptions = {},
): ToolRegistry {
  const { config, workspace, user, github } = project;
  const tests = config.testCommand && { command: config.testCommand, passEnv: config.testEnv };
  const tools = createBuiltinTools({
    env: io.env,
    sandboxImage: flags.sandboxImage || io.env["WAOSS_SANDBOX_IMAGE"] || user.sandboxImage,
    tests,
    // Only from you: flags and your own settings, never the project.
    allowedCommands: [...(user.allowedCommands ?? []), ...(flags.allowCommand ?? [])],
    github: github && {
      repo: github,
      token: io.env["GITHUB_TOKEN"] || io.env["GH_TOKEN"],
      apiUrl: io.env["WAOSS_GITHUB_API"],
    },
  });
  return new ToolRegistry({
    workspace,
    approve: options.approve,
    recorder: options.recorder,
    secrets: secretsFrom(io.env),
    permissions: permissionsFor(flags, config),
  }).register(...tools);
}

export function limitsFor(
  project: Project,
  flags: AgentFlags,
  env: NodeJS.ProcessEnv,
): Partial<AgentLimits> {
  const lite = isLite(flags, project.user, env);
  const limits: Partial<AgentLimits> = { ...(lite && LITE_LIMITS), ...project.config.limits };
  if (flags.maxIterations) limits.maxIterations = flags.maxIterations;
  if (flags.timeout) limits.timeoutMs = flags.timeout * 1000;
  return limits;
}

/** Project instructions, then what WAOSS remembers about this project. */
export async function instructionsFor(project: Project, lite: boolean): Promise<string> {
  const overview = describeOverview(await scanProject(project.workspace, lite ? 800 : 3000));
  const remembered = memoryPrompt(await project.memory.read(), overview, lite ? 2000 : 6000);
  return [project.config.instructions, remembered].filter(Boolean).join("\n\n");
}

export async function createAgent(
  project: Project,
  flags: AgentFlags,
  io: CliIO,
  tools: ToolRegistry,
): Promise<Agent> {
  const extra = await instructionsFor(project, isLite(flags, project.user, io.env));
  return new Agent({
    provider: createProvider(settingsFor(flags, project, io.env)),
    tools,
    instructions: [CODING_INSTRUCTIONS, extra].filter(Boolean).join("\n\n"),
    limits: limitsFor(project, flags, io.env),
  });
}
