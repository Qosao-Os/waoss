import {
  isSerious,
  reviewChanges,
  runAndVerify,
  runTeam,
  testsFrom,
  type Finding,
  type Review,
  type TestReport,
} from "@waoss/agents";
import {
  mergeChanges,
  printable,
  type AgentEvent,
  type ExecutionResult,
  type FileChange,
  type Message,
} from "@waoss/core";
import { newId } from "@waoss/memory";
import { createProvider, type ProviderSettings } from "@waoss/providers";
import type { Approver } from "@waoss/tools";
import { line, type CliIO } from "./io.js";
import {
  createAgent,
  createRegistry,
  instructionsFor,
  isLite,
  limitsFor,
  settingsFor,
  type AgentFlags,
  type Project,
} from "./project.js";

export interface TaskContext {
  project: Project;
  flags: AgentFlags;
  io: CliIO;
  approve?: Approver;
  /** Asks a yes/no question. Without it, nobody is there to answer. */
  confirm?: (question: string, signal: AbortSignal) => Promise<string>;
  onEvent: (event: AgentEvent) => void;
  /** Progress notes that are not model text. */
  note?: (text: string) => void;
}

export interface TaskOptions {
  history?: readonly Message[];
  sessionId?: string;
  signal?: AbortSignal;
  /** What history and memory call this task, when the task text should not be kept there. */
  label?: string;
  /** Use the coder, tester, debugger and reviewer in turn. */
  team?: boolean;
}

export interface TaskOutcome {
  result: ExecutionResult;
  tests?: TestReport;
  review?: Review;
  /** Files the task left changed. Empty if the change was undone. */
  files: string[];
  changeSet?: string;
  reverted: boolean;
}

export function formatFinding(finding: Finding): string {
  const where = finding.line ? `${finding.file}:${finding.line}` : finding.file;
  const detail = finding.detail ? `\n      ${finding.detail}` : "";
  return printable(`  [${finding.severity}] ${where}  ${finding.title}${detail}`);
}

export function formatReview(review: Review): string {
  const lines = review.findings.map(formatFinding);
  if (lines.length === 0) lines.push("  No problems found.");
  if (review.summary) lines.push("", printable(review.summary));
  if (review.status !== "completed" && review.status !== "rules_only") {
    lines.push(`(The model review did not finish: ${review.status.replace("_", " ")}.)`);
  }
  return lines.join("\n");
}

/**
 * One task from start to finish: run it, test the result, review it, let you
 * keep or undo it, and remember what happened.
 */
export async function performTask(
  context: TaskContext,
  task: string,
  options: TaskOptions = {},
): Promise<TaskOutcome> {
  const { project, flags, io, approve, onEvent } = context;
  const note = context.note ?? ((text: string) => line(io.stderr, text));
  const signal = options.signal ?? new AbortController().signal;
  const settings: ProviderSettings = settingsFor(flags, project, io.env);
  const provider = createProvider(settings);
  const recorder = project.journal.begin(options.label ?? task);
  const tools = createRegistry(project, flags, io, { approve, recorder });

  const changes = (): FileChange[] => mergeChanges(recorder.changes);
  const autoTest =
    flags.test !== false && (project.user.autoTest ?? project.config.autoTest ?? true);
  const wantsReview = flags.review ?? project.user.review ?? project.config.review ?? false;

  let result: ExecutionResult;
  let tests: TestReport | undefined;
  let review: Review | undefined;

  if (options.team) {
    const report = await runTeam(task, {
      provider,
      tools,
      changes: () => recorder.changes,
      instructions: await instructionsFor(project, isLite(flags, project.user, io.env)),
      limits: limitsFor(project, flags, io.env),
      signal,
      onEvent,
      onStage: (role, doing) => note(`\n== ${role}: ${doing}`),
    });
    ({ result, tests, review } = report);
  } else {
    const agent = await createAgent(project, flags, io, tools);
    ({ result, tests } = await runAndVerify(agent, task, {
      runTests: autoTest ? testsFrom(tools) : undefined,
      changed: () => recorder.changes.length > 0,
      history: options.history,
      signal,
      onEvent,
      onTests: (report) => {
        if (report) note(report.passed ? "✓ tests pass" : "✗ tests fail");
        else note("Tests were not run.");
      },
    }));
  }

  if (tests && !tests.passed) {
    note(`\nThe tests are still failing:\n${printable(tests.output.slice(-2000))}`);
  }

  let files = changes().map((change) => change.path);
  let reverted = false;
  if (files.length > 0) {
    // The built-in checks cost nothing, so they always run.
    review ??= await reviewChanges({
      changes: changes(),
      ...(wantsReview && !signal.aborted && { provider, tools }),
      signal,
      onEvent: wantsReview ? silent(onEvent) : undefined,
    });
    const serious = review.findings.filter(isSerious).length;
    const show = wantsReview || options.team || review.findings.length > 0;
    if (show) note(`\nReview:\n${formatReview(review)}`);
    note(`\nChanged: ${files.map((file) => printable(file)).join(", ")}`);

    if (context.confirm && (wantsReview || options.team || serious > 0) && !signal.aborted) {
      // Ctrl+C at this question keeps the files. Undo is still there afterwards.
      const answer = await context
        .confirm("Keep these changes? [Y/n] ", signal)
        .catch((error: unknown) => {
          if (signal.aborted) return "";
          throw error;
        });
      if (/^\s*n(o)?\s*$/i.test(answer)) {
        const undone = await project.journal.undo(project.workspace, { id: recorder.id });
        reverted = undone.conflicts.length === 0 && undone.failed.length === 0;
        note(`Undone: ${undone.restored.map((file) => printable(file)).join(", ") || "nothing"}`);
        if (reverted) files = [];
      }
    }
    if (!reverted) note("`waoss undo` takes them back.");
  }

  const status = reverted ? "undone" : tests?.passed === false ? "tests failing" : result.status;
  await project.memory.addTask({ task: options.label ?? task, status, files });
  await project.sessions.save(options.sessionId ?? newId(), result.messages);

  return {
    result,
    tests,
    review,
    files,
    changeSet: files.length ? recorder.id : undefined,
    reverted,
  };
}

/** The reviewer's prose is printed once, as the summary, not streamed as well. */
function silent(onEvent: (event: AgentEvent) => void) {
  return (event: AgentEvent) => {
    if (event.type === "tool_started" || event.type === "model_retry") onEvent(event);
  };
}
