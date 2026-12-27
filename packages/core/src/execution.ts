import type { ErrorInfo } from "./errors.js";
import type { Message, ToolCall } from "./messages.js";
import type { ModelResponse, TokenUsage } from "./provider.js";

export interface Task {
  /** Generated when left out. */
  id?: string;
  prompt: string;
}

export interface AgentLimits {
  /** Model calls per run. */
  maxIterations: number;
  maxToolCalls: number;
  timeoutMs: number;
  /** Size of one model request, counted in characters. */
  maxContextChars: number;
  maxToolResultChars: number;
  /** Extra attempts for a model call that failed with a temporary error. */
  maxRetries: number;
}

export type ExecutionStatus = "completed" | "failed" | "cancelled" | "timed_out" | "limit_reached";

export type LimitKind = "iterations" | "tool_calls" | "context_size" | "output_length";

export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: string;
  ok: boolean;
  errorCode?: string;
  durationMs: number;
}

export interface ExecutionResult {
  taskId: string;
  status: ExecutionStatus;
  /** Text of the last model response. */
  output: string;
  limit?: LimitKind;
  error?: ErrorInfo;
  iterations: number;
  toolCalls: ToolCallRecord[];
  /** Sum of what the provider reported. Absent if it reported nothing. */
  usage?: TokenUsage;
  /** The whole conversation. Pass it back as `history` to continue. */
  messages: Message[];
  startedAt: string;
  durationMs: number;
}

export type AgentEvent =
  | { type: "run_started"; taskId: string }
  | { type: "model_request"; iteration: number }
  | { type: "text_delta"; delta: string }
  | { type: "model_response"; iteration: number; response: ModelResponse; durationMs: number }
  | { type: "model_retry"; attempt: number; delayMs: number; error: ErrorInfo }
  | { type: "tool_started"; call: ToolCall }
  | { type: "tool_finished"; record: ToolCallRecord }
  | { type: "run_finished"; result: ExecutionResult };

export interface RunOptions {
  signal?: AbortSignal;
  history?: readonly Message[];
  onEvent?: (event: AgentEvent) => void;
}

export interface AgentRunner {
  run(task: string | Task, options?: RunOptions): Promise<ExecutionResult>;
}
