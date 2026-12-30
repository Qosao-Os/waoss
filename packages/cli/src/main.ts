import { createRequire } from "node:module";
import { printable, toErrorInfo } from "@waoss/core";
import { PROVIDER_PRESETS } from "@waoss/providers";
import { Argument, Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { chat } from "./commands/agent.js";
import { dashboard } from "./commands/dashboard.js";
import { docs } from "./commands/docs.js";
import { doctor } from "./commands/doctor.js";
import { fixIssue, issues, showIssue } from "./commands/github.js";
import { changes, memory, sessions, undo, type MemoryAction } from "./commands/history.js";
import { showModels, showProviders, showTools } from "./commands/info.js";
import { init } from "./commands/init.js";
import { review } from "./commands/review.js";
import { runTask } from "./commands/run.js";
import { use } from "./commands/use.js";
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
    .option("--provider <name>", `one of ${Object.keys(PROVIDER_PRESETS).join(", ")}`)
    .option("--base-url <url>", "OpenAI-compatible server, e.g. http://localhost:11434/v1")
    .option("--sandbox-image <image>", "run tests and commands inside a local Docker container")
    .addOption(new Option("--api <name>", "wire format").choices(["responses", "chat-completions"]))
    .option("--lite", "smaller requests, for phones (on by default in Termux)")
    .option("--no-lite", "turn lite mode off")
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.stdout.write(text),
      writeErr: (text) => io.stderr.write(text),
    });

  /** Every command gets the global options merged into its own. */
  const action =
    <Args extends unknown[]>(run: (flags: never, ...args: Args) => Promise<number>) =>
    async (...received: unknown[]) => {
      const command = received.at(-1) as Command;
      const args = received.slice(0, -2) as Args;
      finish(await run(command.optsWithGlobals() as never, ...args));
    };

  program
    .command("init")
    .description("create waoss.config.json for this project")
    .option("--force", "replace an existing file")
    .action(action((flags) => init(flags, io)));

  agentOptions(program.command("run <task...>").description("run one task, then exit"))
    .option("--json", "print the full result as JSON")
    .action(action((flags, words: string[]) => runTask(words.join(" "), flags, io)));

  agentOptions(
    program
      .command("team <task...>")
      .description("run a task with coder, tester and reviewer agents"),
  )
    .option("--json", "print the full result as JSON")
    .action(
      action((flags: object, words: string[]) =>
        runTask(words.join(" "), { ...flags, team: true }, io),
      ),
    );

  agentOptions(program.command("agent").description("chat and change code interactively")).action(
    action((flags) => chat(flags, io)),
  );

  program
    .command("review")
    .description("look for problems in your uncommitted changes")
    .option("--staged", "only what is staged for commit")
    .option("--rules-only", "only the built-in checks, without a model")
    .option("--json", "print the findings as JSON")
    .action(action((flags) => review(flags, io)));

  program
    .command("undo [id]")
    .description("take back the last change WAOSS made, or the one named")
    .option("--force", "also overwrite files edited since")
    .action(action((flags, id: string | undefined) => undo(id, flags, io)));

  program
    .command("changes")
    .description("list what WAOSS has changed in this project")
    .action(action((flags) => changes(flags, io)));

  program
    .command("memory")
    .description("what WAOSS remembers about this project")
    .addArgument(
      new Argument("[action]").choices(["list", "add", "remove", "clear", "show"]).default("list"),
    )
    .argument("[words...]", "the note to add, or the number to remove")
    .action(async (chosen: MemoryAction, words: string[], _options: unknown, command: Command) => {
      finish(await memory(chosen, words, command.optsWithGlobals(), io));
    });

  program
    .command("sessions")
    .description("list saved conversations")
    .action(action((flags) => sessions(flags, io)));

  program
    .command("use [provider] [model]")
    .description("save your provider and model")
    .action(
      action((flags, provider: string | undefined, model: string | undefined) =>
        use(provider, model, flags, io),
      ),
    );

  program
    .command("issues")
    .description("list the GitHub issues of this project")
    .addOption(new Option("--state <state>").choices(["open", "closed", "all"]).default("open"))
    .action(action((flags) => issues(flags, io)));

  program
    .command("issue")
    .description("show one GitHub issue")
    .argument("<number>", "issue number", positiveInteger)
    .action(action((flags, number: number) => showIssue(number, flags, io)));

  agentOptions(program.command("fix").description("have an agent work on a GitHub issue"))
    .argument("<number>", "issue number", positiveInteger)
    .action(action((flags, number: number) => fixIssue(number, flags, io)));

  agentOptions(
    program.command("docs [kinds...]").description("write readme, api and setup documents"),
  )
    .option("--offline", "from the code alone, without a model")
    .option("--force", "replace documents that already exist")
    .action(action((flags, kinds: string[]) => docs(kinds, flags, io)));

  agentOptions(program.command("dashboard").description("open WAOSS in your browser"))
    .option("--port <n>", "port on this machine (default 4317)", positiveInteger)
    .action(action((flags) => dashboard(flags, io)));

  const info = [
    ["providers", "show the providers and your current setup", showProviders],
    ["models", "list the models your server offers", showModels],
    ["tools", "list the tools and who may use them", showTools],
  ] as const;
  for (const [name, description, show] of info) {
    program
      .command(name)
      .description(description)
      .action(action((flags) => show(flags, io)));
  }

  program
    .command("doctor")
    .description("check that everything is set up")
    .option("--online", "also contact the model server")
    .action(action((flags) => doctor(flags, io)));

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
    .option("--allow-delete", "delete files without asking")
    .option("--allow-execute", "run tests without asking")
    .option(
      "--allow-command <program>",
      "let this program run without asking (repeatable)",
      (value: string, list: string[] = []) => [...list, value],
    )
    .option("--allow-git", "create branches and commits without asking")
    .option("--read-only", "no changes and no commands")
    .option("--review", "have the model review changes before you keep them")
    .option("--no-review", "skip the model review")
    .option("--no-test", "do not run the tests after changes")
    .option("--continue", "carry on from the last conversation")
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
