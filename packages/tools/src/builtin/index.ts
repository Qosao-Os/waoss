import type { Tool } from "../tool.js";
import { listDirectoryTool, readFileTool, writeFileTool } from "./files.js";
import { createGitTools } from "./git.js";
import { searchFilesTool, searchTextTool } from "./search.js";
import { createTestTool, type TestRunnerOptions } from "./tests.js";

export { createGitTools, createTestTool, listDirectoryTool, readFileTool, writeFileTool };
export { searchFilesTool, searchTextTool };
export type { TestRunnerOptions };

export interface BuiltinToolOptions {
  /** run_tests only exists when a test command is configured. */
  tests?: TestRunnerOptions;
  env?: NodeJS.ProcessEnv;
}

export function createBuiltinTools(options: BuiltinToolOptions = {}): Tool[] {
  const env = options.env ?? process.env;
  return [
    readFileTool,
    writeFileTool,
    listDirectoryTool,
    searchFilesTool,
    searchTextTool,
    ...createGitTools(env),
    ...(options.tests ? [createTestTool({ env, ...options.tests })] : []),
  ];
}
