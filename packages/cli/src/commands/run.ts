import { isSerious } from "@waoss/agents";
import { WaossError, type ExecutionStatus, type Message } from "@waoss/core";
import { askOnce, createApprover } from "../approval.js";
import { line, type CliIO } from "../io.js";
import { openProject, type AgentFlags, type Project } from "../project.js";
import { createRenderer } from "../render.js";
import { performTask, type TaskOutcome } from "../task.js";

const EXIT_CODES: Record<ExecutionStatus, number> = {
  completed: 0,
  failed: 1,
  limit_reached: 2,
  timed_out: 124,
  cancelled: 130,
};

/** Serious review findings, with nobody there to decide about them. */
const EXIT_NEEDS_REVIEW = 3;

export type RunFlags = AgentFlags & { json?: boolean; team?: boolean };

export async function runTask(task: string, flags: RunFlags, io: CliIO): Promise<number> {
  return runIn(await openProject(flags, io), task, flags, io);
}

export async function runIn(
  project: Project,
  task: string,
  flags: RunFlags,
  io: CliIO,
  label?: string,
): Promise<number> {
  const abort = new AbortController();
  // The first Ctrl+C stops the run cleanly, a second one quits.
  const interrupt = () => {
    if (abort.signal.aborted) process.exit(130);
    abort.abort();
  };
  const ask = io.interactive ? askOnce(io, interrupt) : undefined;
  const approve = ask && createApprover(io, ask);
  const granted =
    flags.allowWrite ||
    flags.allowDelete ||
    flags.allowExecute ||
    flags.allowGit ||
    flags.allowCommand?.length;
  if (!approve && !flags.readOnly && !granted) {
    line(
      io.stderr,
      "No terminal to ask for approval, so this run cannot write or execute. See --allow-write and --allow-execute.",
    );
  }

  let history: readonly Message[] | undefined;
  let sessionId: string | undefined;
  if (flags.continue) {
    const session = await project.sessions.load();
    if (!session) throw new WaossError("no_session", "There is no earlier session to continue.");
    history = session.messages;
    sessionId = session.id;
  }

  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const outcome = await performTask(
      {
        project,
        flags,
        io,
        approve,
        confirm: ask,
        onEvent: createRenderer(io, { quiet: flags.json }),
      },
      task,
      { history, sessionId, signal: abort.signal, team: flags.team, label },
    );
    if (flags.json) printJson(io, outcome);
    return exitCode(outcome, flags.review === true && !ask);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

function exitCode(outcome: TaskOutcome, unattendedReview: boolean): number {
  if (outcome.result.status !== "completed") return EXIT_CODES[outcome.result.status];
  if (outcome.tests && !outcome.tests.passed) return 1;
  if (unattendedReview && outcome.review?.findings.some(isSerious)) return EXIT_NEEDS_REVIEW;
  return 0;
}

function printJson(io: CliIO, { result, tests, review, files }: TaskOutcome): void {
  // providerState is opaque replay data and only adds noise.
  const hide = (key: string, value: unknown) => (key === "providerState" ? undefined : value);
  line(io.stdout, JSON.stringify({ ...result, tests, review, files }, hide, 2));
}
