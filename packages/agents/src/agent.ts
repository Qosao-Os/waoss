import { randomUUID } from "node:crypto";
import {
  abortable,
  CancelledError,
  ProviderError,
  redact,
  sleep,
  TimeoutError,
  toErrorInfo,
  type AgentEvent,
  type AgentLimits,
  type AgentRunner,
  type ErrorInfo,
  type ExecutionResult,
  type ExecutionStatus,
  type LimitKind,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type RunOptions,
  type Task,
  type TokenUsage,
  type ToolCall,
  type ToolCallRecord,
  type ToolOutcome,
  type ToolRuntime,
} from "@waoss/core";
import { fitToContext } from "./context.js";
import { resolveLimits } from "./limits.js";
import { retryDelay, type RetryPolicy } from "./retry.js";

export interface AgentOptions {
  provider: ModelProvider;
  tools?: ToolRuntime;
  instructions?: string;
  limits?: Partial<AgentLimits>;
  temperature?: number;
  maxOutputTokens?: number;
  retryPolicy?: RetryPolicy;
}

export class Agent implements AgentRunner {
  readonly limits: Readonly<AgentLimits>;

  constructor(private readonly options: AgentOptions) {
    this.limits = resolveLimits(options.limits);
  }

  /** Never rejects for model or tool trouble: look at `status` on the result. */
  run(task: string | Task, options: RunOptions = {}): Promise<ExecutionResult> {
    return new Run(this.options, this.limits, task, options).execute();
  }
}

interface Ending {
  status: ExecutionStatus;
  limit?: LimitKind;
  error?: ErrorInfo;
}

const limitReached = (limit: LimitKind): Ending => ({ status: "limit_reached", limit });

/** The state of one run, kept apart so that one Agent can run several at once. */
class Run {
  private readonly taskId: string;
  private readonly messages: Message[];
  private readonly toolCalls: ToolCallRecord[] = [];
  private readonly abort = new AbortController();
  private usage: TokenUsage | undefined;
  private iterations = 0;
  private output = "";

  constructor(
    private readonly agent: AgentOptions,
    private readonly limits: Readonly<AgentLimits>,
    task: string | Task,
    private readonly options: RunOptions,
  ) {
    const { id, prompt } = typeof task === "string" ? { id: undefined, prompt: task } : task;
    this.taskId = id ?? randomUUID();
    this.messages = [...(options.history ?? []), { role: "user", content: prompt }];
  }

  async execute(): Promise<ExecutionResult> {
    const startedAt = new Date();
    const timer = setTimeout(() => {
      const message = `The run took longer than ${this.limits.timeoutMs} ms.`;
      this.abort.abort(new TimeoutError(message));
    }, this.limits.timeoutMs);
    const cancel = () => this.abort.abort(new CancelledError());
    if (this.options.signal?.aborted) cancel();
    else this.options.signal?.addEventListener("abort", cancel, { once: true });

    let ending: Ending;
    try {
      this.emit({ type: "run_started", taskId: this.taskId });
      ending = await this.loop();
    } catch (error) {
      ending = this.endingFor(error);
    } finally {
      clearTimeout(timer);
      this.options.signal?.removeEventListener("abort", cancel);
    }

    this.answerPendingCalls(ending);
    const result: ExecutionResult = {
      taskId: this.taskId,
      ...ending,
      output: this.output,
      iterations: this.iterations,
      toolCalls: this.toolCalls,
      ...(this.usage && { usage: this.usage }),
      messages: this.messages,
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
    };
    this.emit({ type: "run_finished", result });
    return result;
  }

  private async loop(): Promise<Ending> {
    while (this.iterations < this.limits.maxIterations) {
      this.abort.signal.throwIfAborted();
      const request = this.buildRequest();
      if (!request) return limitReached("context_size");

      this.iterations++;
      const response = await this.callModel(request);
      this.record(response);

      if (response.finishReason === "content_filter") {
        const message = "The provider's content filter stopped the reply.";
        return { status: "failed", error: { code: "content_filter", message } };
      }
      // A cut-off reply may hold half a tool call, so nothing in it is run.
      if (response.finishReason === "length") return limitReached("output_length");
      if (response.toolCalls.length === 0) return { status: "completed" };
      if (this.toolCalls.length + response.toolCalls.length > this.limits.maxToolCalls) {
        return limitReached("tool_calls");
      }
      // One at a time: later calls often depend on earlier ones, and approvals stay readable.
      for (const call of response.toolCalls) await this.runTool(call);
    }
    return limitReached("iterations");
  }

  private buildRequest(): ModelRequest | undefined {
    const { instructions, temperature, maxOutputTokens } = this.agent;
    const tools = this.agent.tools?.specs() ?? [];
    const overhead = (instructions?.length ?? 0) + JSON.stringify(tools).length;
    const messages = fitToContext(this.messages, this.limits.maxContextChars - overhead);
    return messages && { instructions, messages, tools, temperature, maxOutputTokens };
  }

  private async callModel(request: ModelRequest): Promise<ModelResponse> {
    const { signal } = this.abort;
    const policy = this.agent.retryPolicy ?? retryDelay;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      this.emit({ type: "model_request", iteration: this.iterations });
      const started = Date.now();
      try {
        const response = await this.requestOnce(request);
        const durationMs = Date.now() - started;
        this.emit({ type: "model_response", iteration: this.iterations, response, durationMs });
        return response;
      } catch (error) {
        signal.throwIfAborted();
        const delayMs = attempt < this.limits.maxRetries ? policy(error, attempt) : undefined;
        if (delayMs === undefined) throw error;
        const info = describeError(error);
        this.emit({ type: "model_retry", attempt: attempt + 1, delayMs, error: info });
        await sleep(delayMs, signal);
      }
    }
  }

  private async requestOnce(request: ModelRequest): Promise<ModelResponse> {
    const { provider } = this.agent;
    const { signal } = this.abort;
    if (!provider.stream) {
      const response = await abortable(provider.generate(request, { signal }), signal);
      if (response.content) this.emit({ type: "text_delta", delta: response.content });
      return response;
    }

    const events = provider.stream(request, { signal })[Symbol.asyncIterator]();
    try {
      for (;;) {
        // abortable: a provider that ignores the signal still cannot keep the run alive.
        const next = await abortable(events.next(), signal);
        if (next.done) {
          const message = "The stream ended without a reply.";
          throw new ProviderError("provider_stream", message, { retryable: true });
        }
        if (next.value.type === "done") return next.value.response;
        this.emit({ type: "text_delta", delta: next.value.delta });
      }
    } finally {
      // Not awaited, for the same reason. Its outcome no longer matters.
      events.return?.().catch(() => undefined);
    }
  }

  private record({ content, toolCalls, providerState, usage }: ModelResponse): void {
    this.output = content;
    if (usage) {
      this.usage = {
        inputTokens: (this.usage?.inputTokens ?? 0) + usage.inputTokens,
        outputTokens: (this.usage?.outputTokens ?? 0) + usage.outputTokens,
      };
    }
    this.messages.push({
      role: "assistant",
      content,
      ...(toolCalls.length > 0 && { toolCalls }),
      ...(providerState && { providerState }),
    });
  }

  private async runTool(call: ToolCall): Promise<void> {
    const { signal } = this.abort;
    signal.throwIfAborted();
    this.emit({ type: "tool_started", call });
    const started = Date.now();
    const outcome: ToolOutcome = this.agent.tools
      ? await abortable(this.agent.tools.run(call, { signal }), signal)
      : { ok: false, error: { code: "unknown_tool", message: "This agent has no tools." } };

    const record: ToolCallRecord = {
      id: call.id,
      name: call.name,
      arguments: call.arguments,
      ok: outcome.ok,
      ...(!outcome.ok && { errorCode: outcome.error.code }),
      durationMs: Date.now() - started,
    };
    this.toolCalls.push(record);
    this.answer(call, this.toContent(outcome), !outcome.ok);
    this.emit({ type: "tool_finished", record });
  }

  private answer(call: ToolCall, content: string, isError: boolean): void {
    this.messages.push({ role: "tool", toolCallId: call.id, name: call.name, content, isError });
  }

  private toContent(outcome: ToolOutcome): string {
    const value = outcome.ok ? outcome.output : { error: outcome.error };
    const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
    const limit = this.limits.maxToolResultChars;
    if (text.length <= limit) return text;
    return `${text.slice(0, limit)}\n[truncated: ${text.length - limit} more characters]`;
  }

  private endingFor(error: unknown): Ending {
    const { signal } = this.abort;
    if (!signal.aborted) return { status: "failed", error: describeError(error) };
    const status = signal.reason instanceof TimeoutError ? "timed_out" : "cancelled";
    return { status, error: describeError(signal.reason) };
  }

  /** Providers reject a conversation in which a tool call never got a result. */
  private answerPendingCalls(ending: Ending): void {
    const last = this.messages.findLastIndex((message) => message.role === "assistant");
    const assistant = this.messages[last];
    if (assistant?.role !== "assistant") return;
    const results = this.messages.slice(last + 1);
    const answered = new Set(results.flatMap((m) => (m.role === "tool" ? [m.toolCallId] : [])));
    for (const call of assistant.toolCalls ?? []) {
      if (answered.has(call.id)) continue;
      this.answer(call, `No result: the run stopped (${ending.limit ?? ending.status}).`, true);
    }
  }

  private emit(event: AgentEvent): void {
    this.options.onEvent?.(event);
  }
}

function describeError(error: unknown): ErrorInfo {
  const { code, message } = toErrorInfo(error);
  return { code, message: redact(message) };
}
