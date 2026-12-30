import { createInterface } from "node:readline/promises";
import { printable, toErrorInfo, WaossError, type Message } from "@waoss/core";
import { newId } from "@waoss/memory";
import { isProviderName, listModels, PROVIDER_PRESETS, requireApiKey } from "@waoss/providers";
import { createApprover } from "../approval.js";
import { line, type CliIO } from "../io.js";
import { openProject, settingsFor, type AgentFlags } from "../project.js";
import { createRenderer } from "../render.js";
import { formatReview, performTask } from "../task.js";
import { showChanges, showMemory, showSessions, undoIn } from "./history.js";
import { reviewWorkingTree } from "./review.js";

const HELP = `Type a question or a task. The conversation carries on until /clear.

/team <task>       use a coder, tester, debugger and reviewer
/review            review the uncommitted changes
/undo              take back the last change
/changes           list what WAOSS has changed
/model <id>        switch model
/provider <name>   switch provider (${Object.keys(PROVIDER_PRESETS).join(", ")})
/models            list the server's models
/remember <text>   keep a preference for this project
/memory            show what is remembered
/forget <number>   remove a note
/sessions          list saved conversations
/clear             forget the conversation so far
/exit              leave (Ctrl+D works too)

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
  // Switching model or provider changes these, not your saved settings.
  const current: AgentFlags = { ...flags };
  let history: Message[] = [];
  let sessionId = newId();
  if (flags.continue) {
    const session = await project.sessions.load();
    if (session) ({ messages: history, id: sessionId } = session);
  }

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

  const question = (text: string, signal: AbortSignal) => terminal.question(text, { signal });
  const context = () => ({
    project,
    flags: current,
    io,
    approve: createApprover(io, question),
    confirm: question,
    onEvent: createRenderer(io),
  });

  async function task(text: string, team: boolean) {
    running = new AbortController();
    try {
      const outcome = await performTask(context(), text, {
        history: team ? undefined : history,
        sessionId: team ? undefined : sessionId,
        signal: running.signal,
        team,
      });
      if (!team) history = outcome.result.messages;
      // The model should not go on believing in edits that were taken back.
      if (outcome.reverted) {
        history.push(
          { role: "user", content: "I undid your file changes from the last task." },
          { role: "assistant", content: "Understood. The files are as they were before." },
        );
      }
    } finally {
      running = undefined;
    }
  }

  function describeModel(): string {
    const settings = settingsFor(current, project, io.env);
    return `${settings.provider} · ${settings.model ?? "(no model)"}`;
  }

  async function command(name: string, rest: string): Promise<boolean> {
    switch (name) {
      case "/exit":
      case "/quit":
        return false;
      case "/help":
        line(io.stderr, HELP);
        break;
      case "/clear":
        history = [];
        sessionId = newId();
        line(io.stderr, "Forgotten.");
        break;
      case "/model":
        if (rest) current.model = rest;
        line(io.stderr, printable(describeModel()));
        break;
      case "/provider": {
        const [provider = "", model] = rest.split(/\s+/);
        if (!isProviderName(provider)) {
          line(io.stderr, `Choose one of: ${Object.keys(PROVIDER_PRESETS).join(", ")}`);
          break;
        }
        Object.assign(current, { provider, model, baseUrl: undefined, api: undefined });
        line(io.stderr, printable(describeModel()));
        break;
      }
      case "/models": {
        const settings = settingsFor(current, project, io.env);
        requireApiKey(settings);
        for (const id of await listModels(settings)) line(io.stderr, printable(id));
        break;
      }
      case "/undo":
        await undoIn(project, io);
        history.push(
          { role: "user", content: "I undid your last file changes." },
          { role: "assistant", content: "Understood. I will read the files again if I need them." },
        );
        break;
      case "/changes":
        await showChanges(project, io);
        break;
      case "/remember":
        line(io.stderr, `Saved as note ${await project.memory.remember(rest)}.`);
        break;
      case "/memory":
        await showMemory(project, io);
        break;
      case "/forget":
        line(io.stderr, (await project.memory.forget(Number(rest))) ? "Removed." : "No such note.");
        break;
      case "/sessions":
        await showSessions(project, io);
        break;
      case "/review": {
        running = new AbortController();
        try {
          const found = await reviewWorkingTree(project, current, io, running.signal);
          line(io.stderr, formatReview(found));
        } finally {
          running = undefined;
        }
        break;
      }
      case "/team":
        if (rest) await task(rest, true);
        else line(io.stderr, "Say what the team should do: /team <task>");
        break;
      default:
        line(io.stderr, `Unknown command ${name}. Try /help.`);
    }
    return true;
  }

  try {
    line(io.stderr, printable(`WAOSS · ${describeModel()} · ${project.workspace.root}`));
    if (history.length > 0) line(io.stderr, "Continuing the last conversation.");
    line(io.stderr, "Type a task or a question, or /help.");

    for (;;) {
      let input: string;
      try {
        input = (await terminal.question("\n> ", { signal: closed.signal })).trim();
      } catch (error) {
        if (closed.signal.aborted) break;
        throw error;
      }
      if (input === "") continue;
      try {
        if (input.startsWith("/")) {
          const [name = "", ...rest] = input.split(" ");
          if (!(await command(name, rest.join(" ").trim()))) break;
        } else {
          await task(input, false);
        }
      } catch (error) {
        if (closed.signal.aborted) break;
        // One failed command should not end the whole conversation.
        line(io.stderr, `error: ${printable(toErrorInfo(error).message)}`);
      }
    }
    return 0;
  } finally {
    terminal.close();
  }
}
