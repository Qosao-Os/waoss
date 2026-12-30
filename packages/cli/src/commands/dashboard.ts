import { Writable } from "node:stream";
import { diffLines, mergeChanges, WaossError, type AgentEvent, type Message } from "@waoss/core";
import { newId } from "@waoss/memory";
import { isProviderName, PROVIDER_PRESETS } from "@waoss/providers";
import { startDashboard, type Backend, type RunHooks } from "@waoss/server";
import { line, type CliIO } from "../io.js";
import { isLite, openProject, settingsFor, type AgentFlags, type Project } from "../project.js";
import { subject } from "../render.js";
import { formatReview, performTask } from "../task.js";
import { reviewWorkingTree } from "./review.js";

const MAX_LISTED_FILES = 3000;
const MAX_SHOWN_CHARS = 200_000;

/** Turns agent events into what the page shows. */
function forward(hooks: RunHooks): (event: AgentEvent) => void {
  return (event) => {
    if (event.type === "text_delta") hooks.emit({ type: "text", text: event.delta });
    else if (event.type === "tool_started") {
      const detail = subject(event.call.arguments);
      hooks.emit({ type: "tool", name: event.call.name, detail });
    } else if (event.type === "tool_finished" && !event.record.ok) {
      const text = `${event.record.name} did not work: ${event.record.errorCode}`;
      hooks.emit({ type: "note", text });
    } else if (event.type === "model_retry") {
      hooks.emit({ type: "note", text: `The model call failed, retrying: ${event.error.message}` });
    }
  };
}

/** The dashboard's view of one project, with the same rules as the terminal. */
export function createBackend(project: Project, flags: AgentFlags, io: CliIO): Backend {
  const current: AgentFlags = { ...flags };
  let history: Message[] = [];
  let sessionId = newId();

  const note = (text: string) => {
    history.push({ role: "user", content: text }, { role: "assistant", content: "Understood." });
  };

  return {
    async state() {
      const settings = settingsFor(current, project, io.env);
      return {
        project: project.workspace.root,
        provider: settings.provider,
        model: settings.model ?? null,
        providers: Object.keys(PROVIDER_PRESETS),
        testCommand: Boolean(project.config.testCommand),
        lite: isLite(current, project.user, io.env),
        github: project.github ? `${project.github.owner}/${project.github.name}` : null,
      };
    },

    async run({ mode, text }, hooks) {
      const say = (message: string) => hooks.emit({ type: "note", text: message.trim() });
      if (mode === "review") {
        const stderr = new Writable({
          write(chunk, _encoding, done) {
            say(String(chunk));
            done();
          },
        });
        const review = await reviewWorkingTree(
          project,
          current,
          { ...io, stderr },
          hooks.signal,
          true,
        );
        hooks.emit({ type: "text", text: formatReview(review) });
        hooks.emit({ type: "done", status: "reviewed", changed: [] });
        return;
      }

      const team = mode === "team";
      const outcome = await performTask(
        {
          project,
          flags: current,
          io,
          onEvent: forward(hooks),
          note: say,
          approve: ({ tool, permission, summary, signal }) =>
            hooks.approve({ tool, permission, summary }, signal),
          confirm: async (question, signal) => {
            const details = { tool: "keep", permission: "review", summary: question };
            const keep = await hooks.approve(details, signal);
            // Closing the page is not the same as asking for an undo.
            return keep || signal.aborted ? "y" : "n";
          },
        },
        text,
        {
          history: team ? undefined : history,
          sessionId: team ? undefined : sessionId,
          signal: hooks.signal,
          team,
        },
      );
      if (!team) history = outcome.result.messages;
      if (outcome.reverted) note("I undid your file changes from the last task.");
      if (outcome.result.error) {
        hooks.emit({ type: "error", message: outcome.result.error.message });
      }
      const status = outcome.reverted ? "undone" : outcome.result.status;
      hooks.emit({ type: "done", status, changed: outcome.files });
    },

    async setModel(provider, model) {
      const same = provider === settingsFor(current, project, io.env).provider;
      if (same) {
        if (model) current.model = model;
        return;
      }
      if (!isProviderName(provider)) {
        throw new WaossError("unknown_provider", `Unknown provider "${provider}".`);
      }
      Object.assign(current, { provider, model, baseUrl: undefined, api: undefined });
    },

    async reset() {
      history = [];
      sessionId = newId();
    },

    async changes() {
      return (await project.journal.list()).map((set) => ({
        id: set.id,
        label: set.label,
        startedAt: set.startedAt,
        undone: set.undoneAt !== undefined,
        files: [...new Set(set.changes.map((change) => change.path))],
      }));
    },

    async diff(id) {
      const set = (await project.journal.list()).find((candidate) => candidate.id === id);
      if (!set) throw new WaossError("not_found", "That change set no longer exists.");
      return mergeChanges(set.changes).map(({ path, before, after }) => ({
        path,
        diff: diffLines(before ?? "", after ?? ""),
      }));
    },

    async undo(id, force) {
      const report = await project.journal.undo(project.workspace, { id, force });
      if (report.restored.length > 0) note("I undid some of your earlier file changes.");
      return report;
    },

    memory: () => project.memory.read(),
    async remember(text) {
      await project.memory.remember(text);
    },
    async forget(id) {
      await project.memory.forget(id);
    },

    async files() {
      const found: string[] = [];
      for await (const file of project.workspace.files()) {
        if (found.push(file) >= MAX_LISTED_FILES) break;
      }
      return found.sort();
    },

    async file(path) {
      const read = await project.workspace.readFile(path);
      return {
        path: read.path,
        content: read.content.slice(0, MAX_SHOWN_CHARS),
        truncated: read.truncated || read.content.length > MAX_SHOWN_CHARS,
      };
    },
  };
}

export async function dashboard(flags: AgentFlags & { port?: number }, io: CliIO): Promise<number> {
  const project = await openProject(flags, io);
  const server = await startDashboard({
    backend: createBackend(project, flags, io),
    port: flags.port,
  });
  line(io.stdout, `WAOSS dashboard for ${project.workspace.root}\n`);
  line(io.stdout, `  ${server.url}\n`);
  line(
    io.stdout,
    "Open that address on this device. It works like a password, so do not share it.",
  );
  line(io.stdout, "Ctrl+C stops the dashboard.");

  await new Promise<void>((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await server.close();
  return 0;
}
