import type { Message, ProviderState, ToolCall } from "./messages.js";

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  instructions?: string;
  messages: readonly Message[];
  tools: readonly ToolSpec[];
  temperature?: number;
  maxOutputTokens?: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export type FinishReason = "stop" | "tool_calls" | "length" | "content_filter" | "unknown";

export interface ModelResponse {
  content: string;
  toolCalls: ToolCall[];
  finishReason: FinishReason;
  model: string;
  usage?: TokenUsage;
  providerState?: ProviderState;
}

export type ModelStreamEvent =
  { type: "text"; delta: string } | { type: "done"; response: ModelResponse };

export interface CallOptions {
  signal?: AbortSignal;
}

export interface ModelProvider {
  /** Names the adapter, for example "responses". */
  readonly id: string;
  readonly model: string;
  generate(request: ModelRequest, options?: CallOptions): Promise<ModelResponse>;
  /** Optional. The agent falls back to generate() for providers that cannot stream. */
  stream?(request: ModelRequest, options?: CallOptions): AsyncIterable<ModelStreamEvent>;
}
