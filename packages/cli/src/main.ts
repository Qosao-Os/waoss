import { createRequire } from "node:module";
import { printable, toErrorInfo } from "@waoss/core";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { chat } from "./commands/agent.js";
import { doctor } from "./commands/doctor.js";
import { showModels, showProviders, showTools } from "./commands/info.js";
import { init } from "./commands/init.js";
import { runTask } from "./commands/run.js";
import { processIO, type CliIO } from "./io.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

/** Runs one command and returns the exit code. */
export async function main(argv: readonly string[], io: CliIO = processIO()): Promise<number> {
  let exitCode = 0;
  const program = buildProgram(io, (code) => (exitCode = code));
  try {
    await program.parseAsync([...argv], { from: "user" });
  } catch (error) {
    // Commander has already printed its own message.
    if (error instanceof CommanderError) return error.exitCode;
    io.stderr.write(`error: ${printable(toErrorInfo(error).message)}\n`);
    return 1;
  }
  return exitCode;
}

function buildProgram(io: CliIO, finish: (code: number) => void): Command {
  // Subcommands copy these settings, so they have to be in place before any are added.
  const program = new Command("waoss")
    .description("Coding agents that stay inside your project.")
    .version(version)
    .option("-C, --cwd <dir>", "project directory (default: the current one)")
    .option("-m, --model <id>", "model to use")
    .option("--base-url <url>", "OpenAI-compatible server, e.g. http://localhost:11434/v1")
    .addOption(new Option("--api <name>", "wire format").choices(["responses", "chat-completions"]))
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.stdout.write(text),
      writeErr: (text) => io.stderr.write(text),
    });

  program
    .command("init")
    .description("create waoss.config.json for this project")
    .option("--force", "replace an existing file")
    .action(async (_options, command: Command) => {
      finish(await init(command.optsWithGlobals(), io));
    });

  agentOptions(program.command("run <task...>").description("run one task, then exit"))
    .option("--json", "print the full result as JSON")
    .action(async (words: string[], _options, command: Command) => {
      finish(await runTask(words.join(" "), command.optsWithGlobals(), io));
    });

  agentOptions(program.command("agent").description("work with an agent interactively")).action(
    async (_options, command: Command) => {
      finish(await chat(command.optsWithGlobals(), io));
    },
  );

  const info = [
    ["providers", "show the model adapters and your current setup", showProviders],
    ["models", "list the models your server offers", showModels],
    ["tools", "list the tools and who may use them", showTools],
  ] as const;
  for (const [name, description, action] of info) {
    program
      .command(name)
      .description(description)
      .action(async (_options, command: Command) => {
        finish(await action(command.optsWithGlobals(), io));
      });
  }

  program
    .command("doctor")
    .description("check that everything is set up")
    .option("--online", "also contact the model server")
    .action(async (_options, command: Command) => {
      finish(await doctor(command.optsWithGlobals(), io));
    });

  program
    .command("version")
    .description("print the version")
    .action(() => {
      io.stdout.write(`${version}\n`);
    });

  return program;
}

function agentOptions(command: Command): Command {
  return command
    .option("--allow-write", "write files without asking")
    .option("--allow-execute", "run tests without asking")
    .option("--read-only", "no writing and no test runs")
    .option("--max-iterations <n>", "most model calls for one task", positiveInteger)
    .option("--timeout <seconds>", "time limit for one task", positiveInteger);
}

function positiveInteger(value: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new InvalidArgumentError("Expected a whole number above zero.");
  }
  return number;
}
