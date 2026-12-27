import { WaossError } from "@waoss/core";
import { z } from "zod";
import { findExecutable, runProcess, safeEnv, type ProcessResult } from "../process.js";
import { defineTool, type Tool, type ToolContext } from "../tool.js";
import { isOrdinaryRepository } from "./repository.js";

const MAX_DIFF_BYTES = 24_000;
const MAX_CHANGES = 200;

// Repository configuration can name programs for git to run. These switch off the
// ones that "status" and "diff" would otherwise start.
const SAFE_GIT = [
  "--no-optional-locks",
  "--literal-pathspecs",
  ...["core.fsmonitor=false", "core.hooksPath=/dev/null", "core.quotePath=false", "color.ui=false"]
    .concat("safe.bareRepository=explicit")
    .flatMap((setting) => ["-c", setting]),
];

export function createGitTools(env: NodeJS.ProcessEnv): Tool[] {
  async function git(
    context: ToolContext,
    args: string[],
    maxOutputBytes = 1024 * 1024,
  ): Promise<ProcessResult> {
    const cwd = context.workspace.root;
    const executable = await findExecutable("git", { cwd, env, skipInside: cwd });
    if (!executable) throw new WaossError("git_unavailable", "git was not found on PATH.");

    const result = await runProcess(executable, [...SAFE_GIT, ...args], {
      cwd,
      env: safeEnv(env),
      signal: context.signal,
      timeoutMs: 20_000,
      maxOutputBytes,
      keep: "start",
    });
    if (result.exitCode !== 0) {
      if (/not a git repository/i.test(result.stderr)) {
        throw new WaossError("not_a_git_repository", "The project is not a git repository.");
      }
      throw new WaossError("git_failed", result.stderr.trim().slice(0, 500) || "git failed.");
    }
    return result;
  }

  /** Refuses odd repositories, and returns the settings that switch off their filters. */
  async function inspect(context: ToolContext): Promise<string[]> {
    const where = await git(context, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
    const [top = "", gitDir = ""] = where.stdout.split("\n");
    if (!(await isOrdinaryRepository(context.workspace.root, top, gitDir))) {
      const message = "This repository points somewhere unexpected, so it will not be read.";
      throw new WaossError("untrusted_repository", message);
    }

    // A filter is a program that status and diff run over changed files. Your own
    // (in your user config) stay on. Ones that came with the folder are switched off.
    const config = await git(context, ["config", "--show-scope", "--name-only", "--list"]);
    const filters = new Set<string>();
    for (const line of config.stdout.split("\n")) {
      const match = /^(?:local|worktree)\tfilter\.(.+)\.[a-z]+$/.exec(line);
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

  const gitStatus = defineTool({
    name: "git_status",
    description: "Show the current branch and which files have changed.",
    permission: "read",
    input: z.strictObject({}),
    output: z.object({
      branch: z.string(),
      changes: z.array(z.object({ status: z.string(), path: z.string() })),
      truncated: z.boolean(),
    }),
    async handler(_input, context) {
      const noFilters = await inspect(context);
      const prefix = (await git(context, ["rev-parse", "--show-prefix"])).stdout.trim();
      const status = await git(context, [
        ...noFilters,
        "status",
        "--porcelain=v1",
        "--branch",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--ignore-submodules=all",
        "--",
        ".",
      ]);

      const records = status.stdout.split("\0").filter(Boolean);
      // When output is cut off, the last record may be only part of a path.
      if (status.truncated) records.pop();
      const header = records.shift() ?? "";
      const changes = records
        .map((record) => ({
          status: record.slice(0, 2),
          path: record.slice(3).slice(prefix.length),
        }))
        .filter((change) => !context.workspace.isExcluded(change.path));

      return {
        branch: header.replace(/^## /, ""),
        changes: changes.slice(0, MAX_CHANGES),
        truncated: status.truncated || changes.length > MAX_CHANGES,
      };
    },
  });

  const gitDiff = defineTool({
    name: "git_diff",
    description: "Show uncommitted changes to tracked files. Set staged to see what is staged.",
    permission: "read",
    input: z.strictObject({
      staged: z.boolean().default(false),
      path: z.string().optional().describe("Limit the diff to a file or folder."),
    }),
    output: z.object({
      diff: z.string(),
      /** Changed files left out because they are excluded from the workspace. */
      hiddenFiles: z.number(),
      truncated: z.boolean(),
    }),
    async handler({ staged, path }, context) {
      const mode = staged ? ["--cached"] : [];
      const flags = ["--relative", "--no-renames", "--ignore-submodules=all", ...mode];
      const scope = path === undefined ? "" : (await context.workspace.resolve(path)).relative;
      const noFilters = await inspect(context);

      // Ask for names first, so that excluded files such as .env are never diffed.
      const names = await git(context, [...noFilters, "diff", "--name-only", "-z", ...flags]);
      const changed = names.stdout
        .split("\0")
        .filter(Boolean)
        .filter((file) => !scope || file === scope || file.startsWith(`${scope}/`));
      const visible = changed.filter((file) => !context.workspace.isExcluded(file));
      const hiddenFiles = changed.length - visible.length;
      if (visible.length === 0) return { diff: "", hiddenFiles, truncated: names.truncated };

      const result = await git(
        context,
        [
          ...noFilters,
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          ...flags,
          "--",
          ...visible.slice(0, MAX_CHANGES),
        ],
        MAX_DIFF_BYTES,
      );
      const truncated = names.truncated || result.truncated || visible.length > MAX_CHANGES;
      return { diff: result.stdout, hiddenFiles, truncated };
    },
  });

  return [gitStatus, gitDiff];
}
