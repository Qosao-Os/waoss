import { lstat } from "node:fs/promises";
import path from "node:path";
import { WaossError } from "@waoss/core";
import { z } from "zod";
import { createGit } from "../git-runner.js";
import { defineTool, type Tool, type ToolContext } from "../tool.js";

export const branchName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][\w./-]*$/, "Use letters, digits, '.', '_', '-' and '/'.");

/** Creating branches and commits. Both change the repository, so both ask. */
export function createGitWriteTools(env: NodeJS.ProcessEnv): Tool[] {
  const { git, inspect, localSettings } = createGit(env);

  /** Only files that are named one by one, so nothing excluded can ride along. */
  async function commitPaths(context: ToolContext, paths: string[]): Promise<string[]> {
    const resolved: string[] = [];
    for (const input of paths) {
      const { relative } = await context.workspace.resolve(input);
      const entry = await lstat(path.join(context.workspace.root, relative)).catch(() => undefined);
      if (!relative || entry?.isDirectory()) {
        throw new WaossError("invalid_arguments", `${input} is a folder. List files one by one.`);
      }
      resolved.push(relative);
    }
    return resolved;
  }

  const createBranch = defineTool({
    name: "git_create_branch",
    description: "Create a new branch and switch to it. Uncommitted changes come along.",
    permission: "git",
    input: z.strictObject({ name: branchName }),
    output: z.object({ branch: z.string() }),
    describe: ({ name }) => `Create and switch to the branch ${name}`,
    async handler({ name }, context) {
      const noFilters = await inspect(context);
      await git(context, ["check-ref-format", "--branch", name]);
      await git(context, [...noFilters, "switch", "-c", name]);
      return { branch: name };
    },
  });

  const commit = defineTool({
    name: "git_commit",
    description:
      "Commit the listed files with a message. Git hooks are not run. Name every file; folders are refused.",
    permission: "git",
    input: z.strictObject({
      message: z.string().min(1).max(5000),
      paths: z.array(z.string().min(1)).min(1).max(200),
    }),
    output: z.object({ commit: z.string(), files: z.array(z.string()) }),
    async describe({ message, paths }, context) {
      const files = await commitPaths(context, paths);
      return `Commit ${files.length} file(s): ${files.join(", ")}\nMessage:\n${message}`;
    },
    async handler({ message, paths }, context) {
      const files = await commitPaths(context, paths);
      const noFilters = await inspect(context);
      // A signing program, or a clean-up hook, named by the folder is not run.
      const ownSigner = (await localSettings(context)).some((key) => /^gpg\./i.test(key));
      const quiet = [...noFilters, "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
      await git(context, [...quiet, "add", "--all", "--", ...files]);
      const sign = ownSigner ? ["--no-gpg-sign"] : [];
      await git(context, [...quiet, "commit", "--quiet", ...sign, "-m", message, "--", ...files]);
      const head = await git(context, ["rev-parse", "--short", "HEAD"]);
      return { commit: head.stdout.trim(), files };
    },
  });

  return [createBranch, commit];
}
