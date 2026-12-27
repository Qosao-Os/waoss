import type { ExecutionStatus } from "@waoss/core";
import { askOnce, createApprover } from "../approval.js";
import { line, type CliIO } from "../io.js";
import { createAgent, openProject, type AgentFlags } from "../project.js";
import { createRenderer } from "../render.js";

const EXIT_CODES: Record<ExecutionStatus, number> = {
  completed: 0,
  failed: 1,
  limit_reached: 2,
  timed_out: 124,
  cancelled: 130,
};

export async function runTask(
  task: string,
  flags: AgentFlags & { json?: boolean },
  io: CliIO,
): Promise<number> {
  const project = await openProject(flags, io);
  const abort = new AbortController();
  // The first Ctrl+C stops the run cleanly, a second one quits.
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    abort.abort();
  };
  const approve = io.interactive ? createApprover(io, askOnce(io, interrupt)) : undefined;
  if (!approve && !flags.readOnly && !flags.allowWrite && !flags.allowExecute) {
    line(
      io.stderr,
      "No terminal to ask for approval, so this run cannot write or execute. See --allow-write and --allow-execute.",
    );
  }

  const agent = createAgent(project, flags, io, approve);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const onEvent = createRenderer(io, { quiet: flags.json });
    const result = await agent.run(task, { signal: abort.signal, onEvent });
    if (flags.json) {
      // providerState is opaque replay data and only adds noise.
      const hide = (key: string, value: unknown) => (key === "providerState" ? undefined : value);
      line(io.stdout, JSON.stringify(result, hide, 2));
    }
    return EXIT_CODES[result.status];
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
