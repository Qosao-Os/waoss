import { lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { printable, WaossError } from "@waoss/core";
import { Workspace } from "@waoss/workspace";
import { CONFIG_FILE, detectTestCommand } from "../config.js";
import { line, type CliIO } from "../io.js";
import { projectRoot, type GlobalFlags } from "../project.js";

export async function init(flags: GlobalFlags & { force?: boolean }, io: CliIO): Promise<number> {
  const workspace = await Workspace.open({ root: projectRoot(flags, io) });
  const target = path.join(workspace.root, CONFIG_FILE);
  const testCommand = await detectTestCommand(workspace);
  const config = {
    ...(flags.model && { model: flags.model }),
    ...(testCommand && { testCommand }),
    permissions: { write: "ask", delete: "ask", command: "ask", execute: "ask" },
  };

  if (flags.force) {
    // Writing through a symlink would change a file somewhere else.
    const existing = await lstat(target).catch(() => undefined); // Missing is fine.
    if (existing && !existing.isFile()) {
      throw new WaossError("invalid_config", `${CONFIG_FILE} is not a regular file.`);
    }
  }
  try {
    const flag = flags.force ? "w" : "wx";
    await writeFile(target, `${JSON.stringify(config, null, 2)}\n`, { flag });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const message = `${CONFIG_FILE} already exists. Use --force to replace it.`;
    throw new WaossError("config_exists", message, { cause: error });
  }

  line(io.stdout, `Created ${CONFIG_FILE}`);
  line(
    io.stdout,
    testCommand
      ? `Tests run with: ${printable(testCommand.join(" "))}`
      : 'No test command found. Add "testCommand" to let agents run your tests.',
  );
  line(io.stdout, "\nNext:");
  line(io.stdout, "  export OPENAI_API_KEY=...   (or `waoss use groq|openrouter|ollama`)");
  line(io.stdout, "  waoss use <provider> <model>   (`waoss models` lists them)");
  line(io.stdout, "  waoss doctor");
  return 0;
}
