import type { AgentEvent, AgentRunner, ExecutionResult, Message, ToolRuntime } from "@waoss/core";

export interface TestReport {
  passed: boolean;
  /** The end of the output, where failures are. */
  output: string;
}

/** Runs the project's tests, or returns undefined if that was not allowed. */
export type RunTests = (signal: AbortSignal) => Promise<TestReport | undefined>;

/** The test runner behind the run_tests tool, with its permission rules. */
export function testsFrom(tools: ToolRuntime): RunTests | undefined {
  if (!tools.specs().some((spec) => spec.name === "run_tests")) return undefined;
  return async (signal) => {
    const call = { id: "verify", name: "run_tests", arguments: "{}" };
    const outcome = await tools.run(call, { signal });
    if (!outcome.ok) {
      if (outcome.error.code === "permission_denied") return undefined;
      return { passed: false, output: outcome.error.message };
    }
    const {
      passed,
      stdout = "",
      stderr = "",
    } = outcome.output as {
      passed: boolean;
      stdout?: string;
      stderr?: string;
    };
    return { passed, output: `${stdout}\n${stderr}`.trim().slice(-6000) };
  };
}

/** Tests cut short by Ctrl+C or a Stop button have not failed. */
export async function testUnlessStopped(
  runTests: RunTests,
  signal: AbortSignal,
): Promise<TestReport | undefined> {
  try {
    const report = await runTests(signal);
    return signal.aborted ? undefined : report;
  } catch (error) {
    if (signal.aborted) return undefined;
    throw error;
  }
}

export const fixPrompt = (output: string) =>
  `The tests fail after your changes. Find the cause and fix it. Do not weaken or delete tests to make them pass.\n\nTest output:\n${output}`;

export interface VerifyOptions {
  runTests: RunTests | undefined;
  /** Whether the run changed anything worth testing. */
  changed: () => boolean;
  /** How many times to hand failures back for a fix. */
  attempts?: number;
  history?: readonly Message[];
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
  onTests?: (report: TestReport | undefined) => void;
}

/** Runs a task, then the tests, and lets the agent repair what it broke. */
export async function runAndVerify(
  agent: AgentRunner,
  task: string,
  options: VerifyOptions,
): Promise<{ result: ExecutionResult; tests?: TestReport }> {
  const { runTests, attempts = 2, onEvent } = options;
  const signal = options.signal ?? new AbortController().signal;
  // Each round finishes a run. Only the combined result is announced.
  const forward = (event: AgentEvent) => {
    if (event.type !== "run_finished") onEvent?.(event);
  };

  let result = await agent.run(task, { history: options.history, signal, onEvent: forward });
  let tests: TestReport | undefined;
  if (runTests && options.changed()) {
    for (let attempt = 0; result.status === "completed" && !signal.aborted; attempt++) {
      tests = await testUnlessStopped(runTests, signal);
      if (signal.aborted) {
        result = { ...result, status: "cancelled" };
        break;
      }
      options.onTests?.(tests);
      if (!tests || tests.passed || attempt >= attempts) break;
      const next = await agent.run(fixPrompt(tests.output), {
        history: result.messages,
        signal,
        onEvent: forward,
      });
      result = combine(result, next);
    }
  }
  onEvent?.({ type: "run_finished", result });
  return { result, tests };
}

/** Two runs of one conversation, reported as one. */
export function combine(first: ExecutionResult, next: ExecutionResult): ExecutionResult {
  const usage = first.usage ?? next.usage;
  return {
    ...next,
    taskId: first.taskId,
    startedAt: first.startedAt,
    iterations: first.iterations + next.iterations,
    toolCalls: [...first.toolCalls, ...next.toolCalls],
    durationMs: first.durationMs + next.durationMs,
    ...(usage && {
      usage: {
        inputTokens: (first.usage?.inputTokens ?? 0) + (next.usage?.inputTokens ?? 0),
        outputTokens: (first.usage?.outputTokens ?? 0) + (next.usage?.outputTokens ?? 0),
      },
    }),
  };
}
