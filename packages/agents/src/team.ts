import {
  mergeChanges,
  type AgentEvent,
  type ExecutionResult,
  type ExecutionStatus,
  type FileChange,
  type ModelProvider,
  type ToolRuntime,
} from "@waoss/core";
import { Agent, type AgentOptions } from "./agent.js";
import { CODING_INSTRUCTIONS } from "./instructions.js";
import { reviewChanges, type Review } from "./review.js";
import { READ_TOOLS, restrictTools } from "./roles.js";
import { isSerious } from "./rules.js";
import { combine, fixPrompt, testsFrom, testUnlessStopped, type TestReport } from "./verify.js";

export type Role = "coder" | "tester" | "debugger" | "reviewer";

const EDIT_TOOLS = [...READ_TOOLS, "write_file", "delete_file", "run_command"];

const ROLES: Record<Exclude<Role, "reviewer">, { brief: string; tools: string[] }> = {
  coder: {
    brief: "You are the programmer of a small team. Implement the task. Others test and review.",
    tools: EDIT_TOOLS,
  },
  tester: {
    brief:
      "You are the tester. Add or update tests that would fail without the change, then run them with run_tests if you have it. Do not change the code under test.",
    tools: [...EDIT_TOOLS, "run_tests"],
  },
  debugger: {
    brief: "You are the debugger. Find the root cause of the failure and fix it.",
    tools: [...EDIT_TOOLS, "run_tests"],
  },
};

export interface TeamOptions {
  provider: ModelProvider;
  tools: ToolRuntime;
  /** The file changes made so far, as recorded by the tools. */
  changes: () => readonly FileChange[];
  instructions?: string;
  limits?: AgentOptions["limits"];
  /** Rounds of debugging when tests fail. */
  maxFixes?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  onStage?: (role: Role, note: string) => void;
}

export interface TeamReport {
  status: ExecutionStatus;
  /** All the agents' runs added together. */
  result: ExecutionResult;
  tests?: TestReport;
  review?: Review;
}

/**
 * A coder, a tester, a debugger and a reviewer, one after another. Every stage is
 * an ordinary bounded run, and the number of stages is fixed, so it always ends.
 */
export async function runTeam(task: string, options: TeamOptions): Promise<TeamReport> {
  const { provider, tools, maxFixes = 2 } = options;
  const signal = options.signal ?? new AbortController().signal;
  const onEvent = (event: AgentEvent) => {
    if (event.type !== "run_finished") options.onEvent?.(event);
  };
  let total: ExecutionResult | undefined;
  let tests: TestReport | undefined;
  let review: Review | undefined;

  async function act(role: Exclude<Role, "reviewer">, prompt: string, note: string) {
    options.onStage?.(role, note);
    const { brief, tools: allowed } = ROLES[role];
    const agent = new Agent({
      provider,
      tools: restrictTools(tools, allowed),
      instructions: [CODING_INSTRUCTIONS, options.instructions, brief].filter(Boolean).join("\n\n"),
      limits: options.limits,
    });
    const result = await agent.run(prompt, { signal, onEvent });
    total = total ? combine(total, result) : result;
    return result.status === "completed";
  }

  const changedFiles = () => mergeChanges(options.changes());
  const listed = () =>
    changedFiles()
      .map((change) => `- ${change.path}`)
      .join("\n");
  const runTests = testsFrom(tools);

  async function testAndFix() {
    for (let attempt = 0; runTests && !signal.aborted; attempt++) {
      tests = await testUnlessStopped(runTests, signal);
      if (signal.aborted) return false;
      if (!tests || tests.passed || attempt >= maxFixes) return true;
      const prompt = `${fixPrompt(tests.output)}\n\nThe task was: ${task}`;
      if (!(await act("debugger", prompt, "fixing failing tests"))) return false;
    }
    return true;
  }

  async function finish(): Promise<TeamReport> {
    const result = signal.aborted ? { ...total!, status: "cancelled" as const } : total!;
    const failed = tests?.passed === false && result.status === "completed";
    const report = { ...result, status: failed ? ("failed" as const) : result.status };
    options.onEvent?.({ type: "run_finished", result: report });
    return { status: report.status, result: report, tests, review };
  }

  if (!(await act("coder", task, "writing the change")) || changedFiles().length === 0) {
    return finish();
  }
  const context = `The task was: ${task}\n\nFiles changed so far:\n${listed()}`;
  if (!(await act("tester", context, "testing the change"))) return finish();
  if (!(await testAndFix())) return finish();

  const inspect = () =>
    reviewChanges({ changes: changedFiles(), provider, tools, signal, onEvent });
  options.onStage?.("reviewer", "reviewing the change");
  review = await inspect();
  const serious = review.findings.filter(isSerious);
  if (serious.length > 0 && !signal.aborted) {
    const problems = serious
      .map((f) => `- ${f.file}${f.line ? `:${f.line}` : ""} ${f.title}. ${f.detail}`)
      .join("\n");
    const prompt = `A review found these problems. Fix the ones that are real.\n\n${problems}\n\nThe task was: ${task}`;
    if ((await act("coder", prompt, "addressing the review")) && (await testAndFix())) {
      options.onStage?.("reviewer", "reviewing again");
      review = await inspect();
    }
  }
  return finish();
}
