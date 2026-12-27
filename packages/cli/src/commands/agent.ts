import { createInterface } from "node:readline/promises";
import { printable, WaossError, type Message } from "@waoss/core";
import { createApprover } from "../approval.js";
import { line, type CliIO } from "../io.js";
import { createAgent, openProject, settingsFor, type AgentFlags } from "../project.js";
import { createRenderer } from "../render.js";

const HELP = `/clear   forget the conversation so far
/help    show this
/exit    leave (Ctrl+D works too)

Ctrl+C stops the task that is running.`;

/** The interactive session behind `waoss agent`. */
export async function chat(flags: AgentFlags, io: CliIO): Promise<number> {
  if (!io.interactive) {
    throw new WaossError(
      "no_terminal",
      "`waoss agent` needs a terminal. In scripts, use `waoss run`.",
    );
  }
  const project = await openProject(flags, io);
  const terminal = createInterface({ input: io.stdin, output: io.stderr });
  const closed = new AbortController();
  let running: AbortController | undefined;
  terminal.on("close", () => {
    closed.abort();
    running?.abort();
  });
  terminal.on("SIGINT", () => {
    if (running) running.abort();
    else terminal.close();
  });

  try {
    const approve = createApprover(io, (question, signal) =>
      terminal.question(question, { signal }),
    );
    const agent = createAgent(project, flags, io, approve);
    const { model } = settingsFor(flags, project.config, io.env);
    line(io.stderr, `WAOSS · ${printable(model ?? "")} · ${project.workspace.root}`);
    line(io.stderr, "Type a task, or /help.");

    let history: Message[] = [];
    for (;;) {
      let input: string;
      try {
        input = (await terminal.question("\n> ", { signal: closed.signal })).trim();
      } catch (error) {
        if (closed.signal.aborted) break;
        throw error;
      }

      if (input === "/exit" || input === "/quit") break;
      if (input === "/help") {
        line(io.stderr, HELP);
      } else if (input === "/clear") {
        history = [];
        line(io.stderr, "Forgotten.");
      } else if (input.startsWith("/")) {
        line(io.stderr, `Unknown command ${input}. Try /help.`);
      } else if (input !== "") {
        running = new AbortController();
        const onEvent = createRenderer(io);
        const result = await agent.run(input, { history, signal: running.signal, onEvent });
        running = undefined;
        history = result.messages;
      }
    }
    return 0;
  } finally {
    terminal.close();
  }
}
