import { WaossError } from "@waoss/core";
import { z } from "zod";
import { findExecutable, runProcess, safeEnv } from "../process.js";
import { defineTool, type Tool } from "../tool.js";

export interface TestRunnerOptions {
  /** Program and arguments, for example ["npm", "test"]. The model cannot change it. */
  command: readonly string[];
  /** Extra environment variables the tests need, by name. */
  passEnv?: readonly string[];
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

const MAX_OUTPUT_BYTES = 12_000;

export function createTestTool(options: TestRunnerOptions): Tool {
  const { command, passEnv = [], timeoutMs = 5 * 60_000, env = process.env } = options;
  const [program, ...args] = command;
  if (!program) throw new WaossError("invalid_tool", "The test command is empty.");
  const shown = command.join(" ");

  return defineTool({
    name: "run_tests",
    description: `Run the project's tests (${shown}).`,
    permission: "execute",
    input: z.strictObject({}),
    output: z.object({
      command: z.string(),
      passed: z.boolean(),
      exitCode: z.number().nullable(),
      timedOut: z.boolean(),
      stdout: z.string(),
      stderr: z.string(),
      truncated: z.boolean(),
    }),
    // A little longer than the process timeout, so we report that one and not this one.
    timeoutMs: timeoutMs + 5_000,
    describe() {
      const extra = passEnv.length ? `\nAlso passes: ${passEnv.join(", ")}` : "";
      return `Run: ${shown}\nThis executes code from the project, including anything just written.${extra}`;
    },
    async handler(_input, { workspace, signal }) {
      const cwd = workspace.root;
      const executable = await findExecutable(program, { cwd, env });
      if (!executable) throw new WaossError("spawn_failed", `Cannot find the program ${program}.`);

      // npm and friends are batch files on Windows, which only cmd.exe can start.
      const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
      const file = batch ? (env["ComSpec"] ?? "cmd.exe") : executable;
      const argv = batch ? ["/d", "/s", "/c", program, ...args] : args;

      const result = await runProcess(file, argv, {
        cwd,
        env: safeEnv(env, passEnv),
        signal,
        timeoutMs,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      });
      return { command: shown, passed: result.exitCode === 0 && !result.timedOut, ...result };
    },
  });
}
