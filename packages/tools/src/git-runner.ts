import { WaossError } from "@waoss/core";
import { isOrdinaryRepository } from "./builtin/repository.js";
import { findExecutable, runProcess, safeEnv, type ProcessResult } from "./process.js";
import type { ToolContext } from "./tool.js";

// Repository configuration can name programs for git to run. These switch off the
// ones that the commands used here would otherwise start.
const SAFE_GIT = [
  "--no-optional-locks",
  "--literal-pathspecs",
  ...["core.fsmonitor=false", "core.hooksPath=/dev/null", "core.quotePath=false", "color.ui=false"]
    .concat("safe.bareRepository=explicit")
    .flatMap((setting) => ["-c", setting]),
];

export interface GitOptions {
  maxOutputBytes?: number;
  /** Extra environment, for example credentials for one push. */
  env?: Record<string, string>;
  timeoutMs?: number;
}

export function createGit(env: NodeJS.ProcessEnv) {
  async function git(
    context: Pick<ToolContext, "workspace" | "signal">,
    args: string[],
    options: GitOptions = {},
  ): Promise<ProcessResult> {
    const cwd = context.workspace.root;
    const executable = await findExecutable("git", { cwd, env, skipInside: cwd });
    if (!executable) throw new WaossError("git_unavailable", "git was not found on PATH.");

    const result = await runProcess(executable, [...SAFE_GIT, ...args], {
      cwd,
      env: { ...safeEnv(env), GIT_TERMINAL_PROMPT: "0", ...options.env },
      signal: context.signal,
      timeoutMs: options.timeoutMs ?? 20_000,
      maxOutputBytes: options.maxOutputBytes ?? 1024 * 1024,
      keep: "start",
    });
    if (result.exitCode !== 0) {
      if (/not a git repository/i.test(result.stderr)) {
        throw new WaossError("not_a_git_repository", "The project is not a git repository.");
      }
      const detail = (result.stderr.trim() || result.stdout.trim()).slice(0, 500);
      throw new WaossError("git_failed", detail || "git failed.");
    }
    return result;
  }

  /** Every setting that came with the folder, as "scope<TAB>name" lines. */
  async function localSettings(context: Pick<ToolContext, "workspace" | "signal">) {
    const config = await git(context, ["config", "--show-scope", "--name-only", "--list"]);
    return config.stdout
      .split("\n")
      .map((line) => line.split("\t"))
      .filter(([scope]) => scope === "local" || scope === "worktree")
      .map(([, name = ""]) => name);
  }

  /** Refuses odd repositories, and returns the settings that switch off their filters. */
  async function inspect(context: Pick<ToolContext, "workspace" | "signal">): Promise<string[]> {
    const where = await git(context, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
    const [top = "", gitDir = ""] = where.stdout.split("\n");
    if (!(await isOrdinaryRepository(context.workspace.root, top, gitDir))) {
      const message = "This repository points somewhere unexpected, so it will not be used.";
      throw new WaossError("untrusted_repository", message);
    }

    // A filter is a program that status and diff run over changed files. Your own
    // (in your user config) stay on. Ones that came with the folder are switched off.
    const filters = new Set<string>();
    for (const name of await localSettings(context)) {
      const match = /^filter\.(.+)\.[a-z]+$/.exec(name);
      if (match?.[1]) filters.add(match[1]);
    }
    return [...filters].flatMap((name) => {
      // "-c key=value" splits at the first "=", so such a name cannot be overridden.
      if (name.includes("=")) {
        throw new WaossError("untrusted_repository", `Cannot switch off the filter "${name}".`);
      }
      const settings = ["clean=", "smudge=", "process=", "required=false"];
      return settings.flatMap((setting) => ["-c", `filter.${name}.${setting}`]);
    });
  }

  return { git, inspect, localSettings };
}
