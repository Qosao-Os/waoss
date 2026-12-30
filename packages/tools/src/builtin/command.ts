import path from "node:path";
import { WaossError } from "@waoss/core";
import { z } from "zod";
import { runInContainer } from "../container.js";
import { findExecutable, runProcess, safeEnv } from "../process.js";
import { defineTool, type Tool, type ToolContext } from "../tool.js";

export interface CommandToolOptions {
  /** Programs that may run without asking, chosen by the user. Never taken from a project. */
  allowed?: readonly string[];
  sandboxImage?: string | undefined;
  env?: NodeJS.ProcessEnv;
}

const MAX_OUTPUT_BYTES = 12_000;

// These hand whole strings to another interpreter, so approving the name says nothing.
const ALWAYS_ASK = new Set(
  "sh bash zsh fish dash ksh csh tcsh cmd powershell pwsh env xargs busybox".split(" "),
);
const NEVER_RUN = new Set(["sudo", "su", "doas", "tsu"]);

const NODE_CODE = /^(-[a-z]*[ep]|--(eval|print)\b)|\bdata:/;
// Arguments with which an interpreter takes its program from the command line.
const INLINE_CODE: Record<string, RegExp> = {
  node: NODE_CODE,
  nodejs: NODE_CODE,
  bun: NODE_CODE,
  deno: /^(eval|repl)$/,
  python: /^-[A-Za-z]*c/,
  perl: /^-[A-Za-z0-9]*[eE]/,
  ruby: /^-[A-Za-z]*e/,
  php: /^-[A-Za-z]*[rRBE]/,
};

const programName = (program: string) =>
  path
    .basename(program)
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/, "");

/**
 * Whether an allowed program may run unprompted with these arguments. An argument
 * that names a secret file, or anything outside the project, brings the question back.
 */
function isPreapproved(command: string[], allowed: Set<string>, context: ToolContext): boolean {
  const [program = "", ...args] = command;
  if (!allowed.has(program) || ALWAYS_ASK.has(programName(program))) return false;
  const inline = INLINE_CODE[programName(program).replace(/[\d.]+$/, "")];
  if (inline && args.some((argument) => inline.test(argument))) return false;
  return args.every((argument) => {
    return argument.split("=").every((part) => {
      if (path.isAbsolute(part) || part.startsWith("~")) return false;
      if (part.split(/[\\/]/).includes("..")) return false;
      return !context.workspace.isExcluded(part.replace(/^\.\//, ""));
    });
  });
}

export function createCommandTool(options: CommandToolOptions = {}): Tool {
  const { env = process.env } = options;
  const sandboxImage = options.sandboxImage?.trim() || undefined;
  const allowed = new Set(options.allowed ?? []);

  const tool = defineTool({
    name: "run_command",
    description:
      'Run one program in the project, without a shell. Give the program and each argument separately, for example ["npm", "run", "build"]. Pipes and redirects do not work.',
    permission: "command",
    input: z.strictObject({
      command: z.array(z.string().max(4000)).min(1).max(100),
      cwd: z.string().default(".").describe("Folder relative to the project root."),
      timeoutSeconds: z.number().int().min(1).max(600).default(60),
    }),
    output: z.object({
      exitCode: z.number().nullable(),
      timedOut: z.boolean(),
      stdout: z.string(),
      stderr: z.string(),
      truncated: z.boolean(),
    }),
    // The process has its own, shorter timeout.
    timeoutMs: 610_000,
    describe({ command, cwd }) {
      const shown = command.map((part) =>
        /^[\w./:=@-]+$/.test(part) ? part : JSON.stringify(part),
      );
      const where = cwd === "." ? "" : ` (in ${cwd})`;
      return [
        `Run: ${shown.join(" ")}${where}`,
        sandboxImage
          ? `Runs in Docker image ${sandboxImage}, with no network. The project directory remains writable.`
          : "A command is not limited to the project, can read secret files, and cannot be undone.",
      ].join("\n");
    },
    async handler({ command, cwd, timeoutSeconds }, { workspace, signal }) {
      const [program = "", ...args] = command;
      if (NEVER_RUN.has(programName(program))) {
        throw new WaossError("command_refused", `WAOSS never runs ${program}.`);
      }
      const directory = await workspace.resolve(cwd);
      if (sandboxImage) {
        return runInContainer({
          image: sandboxImage,
          workspaceRoot: workspace.root,
          workingDirectory: directory.relative,
          command,
          env,
          signal,
          timeoutMs: timeoutSeconds * 1000,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          keep: "end",
        });
      }

      const executable = await findExecutable(program, {
        cwd: directory.absolute,
        env,
        skipInside: workspace.root,
      });
      if (!executable) throw new WaossError("spawn_failed", `Cannot find the program ${program}.`);

      // Batch files on Windows need cmd.exe, which would interpret the arguments.
      if (process.platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
        if (args.some((argument) => /[&|<>^%!"]/.test(argument))) {
          throw new WaossError(
            "command_refused",
            "Those characters are not safe for a batch file.",
          );
        }
        return runProcess(env["ComSpec"] ?? "cmd.exe", ["/d", "/s", "/c", program, ...args], run());
      }
      return runProcess(executable, args, run());

      function run() {
        return {
          cwd: directory.absolute,
          env: safeEnv(env),
          signal,
          timeoutMs: timeoutSeconds * 1000,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          keep: "end" as const,
        };
      }
    },
  });
  // Only set when something is allowed, so that a run with no way to ask offers no commands.
  if (allowed.size > 0) {
    tool.preapproved = ({ command }, context) => isPreapproved(command, allowed, context);
  }
  return tool;
}
