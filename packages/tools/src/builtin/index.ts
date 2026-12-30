import type { Tool } from "../tool.js";
import { createCommandTool, type CommandToolOptions } from "./command.js";
import { deleteFileTool, listDirectoryTool, readFileTool, writeFileTool } from "./files.js";
import { createGitWriteTools } from "./git-write.js";
import { createGitTools } from "./git.js";
import { createGitHubTools, type GitHubOptions } from "./github.js";
import { searchFilesTool, searchTextTool } from "./search.js";
import { createTestTool, type TestRunnerOptions } from "./tests.js";

export { createCommandTool, createGitTools, createTestTool };
export { deleteFileTool, listDirectoryTool, readFileTool, writeFileTool };
export { searchFilesTool, searchTextTool };
export type { CommandToolOptions, TestRunnerOptions };
export { createGitWriteTools };
export { collectGitChanges } from "./git.js";
export { runInContainer } from "../container.js";
export * from "./github.js";

export interface BuiltinToolOptions {
  /** run_tests only exists when a test command is configured. */
  tests?: TestRunnerOptions;
  /** Programs run_command may start without asking. */
  allowedCommands?: readonly string[];
  /** Run command and test tools in this Docker image. */
  sandboxImage?: string | undefined;
  /** The GitHub tools only exist when the repository is known. */
  github?: GitHubOptions;
  env?: NodeJS.ProcessEnv;
}

export function createBuiltinTools(options: BuiltinToolOptions = {}): Tool[] {
  const env = options.env ?? process.env;
  return [
    readFileTool,
    writeFileTool,
    deleteFileTool,
    createCommandTool({
      env,
      allowed: options.allowedCommands,
      sandboxImage: options.sandboxImage,
    }),
    listDirectoryTool,
    searchFilesTool,
    searchTextTool,
    ...createGitTools(env),
    ...createGitWriteTools(env),
    ...(options.github ? createGitHubTools({ env, ...options.github }) : []),
    ...(options.tests
      ? [createTestTool({ env, sandboxImage: options.sandboxImage, ...options.tests })]
      : []),
  ];
}
