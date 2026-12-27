export interface ToolCall {
  id: string;
  name: string;
  /** JSON exactly as the model sent it. The tool registry parses and validates it. */
  arguments: string;
}

/**
 * Something a provider needs to see again on the next turn, such as OpenAI's
 * reasoning items. Only the provider that wrote it reads it.
 */
export interface ProviderState {
  provider: string;
  data: unknown;
}

export interface UserMessage {
  role: "user";
  content: string;
}

export interface AssistantMessage {
  role: "assistant";
  content: string;
  toolCalls?: ToolCall[];
  providerState?: ProviderState;
}

export interface ToolMessage {
  role: "tool";
  toolCallId: string;
  name: string;
  content: string;
  isError: boolean;
}

/** System instructions are not a message; they travel on the model request. */
export type Message = UserMessage | AssistantMessage | ToolMessage;
