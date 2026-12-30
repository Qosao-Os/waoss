import { WaossError, type FileChange } from "@waoss/core";
import { WorkspaceError, type Workspace } from "@waoss/workspace";
import { z } from "zod";
import { createGit } from "../git-runner.js";
import { defineTool, type Tool } from "../tool.js";

const MAX_DIFF_BYTES = 24_000;
const MAX_CHANGES = 200;
const MAX_REVIEWED_FILES = 100;

/**
 * The uncommitted (or only the staged) changes with full before and after text,
 * for review. Excluded and binary files are counted as skipped, never read.
 */
export async function collectGitChanges(
  workspace: Workspace,
  env: NodeJS.ProcessEnv,
  options: { staged?: boolean } = {},
): Promise<{ changes: FileChange[]; skipped: number }> {
  const { git, inspect } = createGit(env);
  const context = { workspace, signal: AbortSignal.timeout(60_000) };
  const noFilters = await inspect(context);
  const prefix = (await git(context, ["rev-parse", "--show-prefix"])).stdout.trim();
  const status = await git(context, [
    ...noFilters,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=all",
    "--",
    ".",
  ]);

  /** null when that version does not exist, undefined when it is not text. */
  const blob = async (spec: string) => {
    try {
      const result = await git(context, ["cat-file", "blob", spec]);
      return result.truncated || result.stdout.includes("\0") ? undefined : result.stdout;
    } catch (error) {
      if (error instanceof WaossError && error.code === "git_failed") return null;
      throw error;
    }
  };
  const current = async (file: string) => {
    try {
      const content = await workspace.readFile(file);
      return content.truncated ? undefined : content.content;
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error;
      return error.code === "not_found" ? null : undefined;
    }
  };

  const changes: FileChange[] = [];
  let skipped = 0;
  for (const record of status.stdout.split("\0").filter(Boolean)) {
    const code = record.slice(0, 2);
    const file = record.slice(3).slice(prefix.length);
    if (options.staged && (code[0] === " " || code[0] === "?")) continue;
    if (workspace.isExcluded(file) || changes.length >= MAX_REVIEWED_FILES) {
      skipped++;
      continue;
    }
    const before = await blob(`HEAD:./${file}`);
    const after = options.staged ? await blob(`:./${file}`) : await current(file);
    if (before === undefined || after === undefined) skipped++;
    else if (before !== after) changes.push({ path: file, before, after });
  }
  return { changes, skipped };
}

export function createGitTools(env: NodeJS.ProcessEnv): Tool[] {
  const { git, inspect } = createGit(env);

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
        { maxOutputBytes: MAX_DIFF_BYTES },
      );
      const truncated = names.truncated || result.truncated || visible.length > MAX_CHANGES;
      return { diff: result.stdout, hiddenFiles, truncated };
    },
  });

  return [gitStatus, gitDiff];
}
