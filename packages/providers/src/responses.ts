import type {
  CallOptions,
  FinishReason,
  Message,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  ProviderState,
  ToolCall,
} from "@waoss/core";
import { z } from "zod";
import { resolveEndpoint, type Endpoint, type ProviderOptions } from "./endpoint.js";
import {
  createDeadline,
  errorShape,
  expectShape,
  incompleteStream,
  isJson,
  parseJson,
  readJson,
  send,
  serverEvents,
  serverFailure,
} from "./http.js";

const responseShape = z.looseObject({
  status: z.string().nullish(),
  model: z.string().nullish(),
  output: z.array(z.looseObject({ type: z.string() })).nullish(),
  error: errorShape.nullish(),
  incomplete_details: z.looseObject({ reason: z.string().nullish() }).nullish(),
  usage: z.looseObject({ input_tokens: z.number(), output_tokens: z.number() }).nullish(),
});
const messageItem = z.looseObject({
  content: z.array(z.looseObject({ text: z.string().nullish(), refusal: z.string().nullish() })),
});
const callItem = z.looseObject({ call_id: z.string(), name: z.string(), arguments: z.string() });
const eventShape = z.looseObject({ type: z.string() });
const replayShape = z.object({ model: z.string(), items: z.array(z.unknown()).min(1) });

/** OpenAI's Responses API: POST /responses. */
export class ResponsesProvider implements ModelProvider {
  readonly id = "responses";
  readonly model: string;
  private readonly endpoint: Endpoint;

  constructor(options: ProviderOptions) {
    this.model = options.model;
    this.endpoint = resolveEndpoint(options);
  }

  async generate(request: ModelRequest, { signal }: CallOptions = {}): Promise<ModelResponse> {
    const deadline = createDeadline(this.endpoint.timeoutMs, signal);
    try {
      const body = this.body(request, false);
      const response = await send(this.endpoint, "/responses", deadline, body);
      return this.toResponse(await readJson(response, this.endpoint, deadline));
    } finally {
      deadline.clear();
    }
  }

  async *stream(
    request: ModelRequest,
    { signal }: CallOptions = {},
  ): AsyncGenerator<ModelStreamEvent> {
    const deadline = createDeadline(this.endpoint.timeoutMs, signal);
    try {
      const body = this.body(request, true);
      const response = await send(this.endpoint, "/responses", deadline, body);
      // Some compatible servers ignore "stream" and answer in one piece.
      if (isJson(response)) {
        const reply = this.toResponse(await readJson(response, this.endpoint, deadline));
        if (reply.content) yield { type: "text", delta: reply.content };
        yield { type: "done", response: reply };
        return;
      }

      const finished: unknown[] = [];
      for await (const data of serverEvents(response, this.endpoint, deadline)) {
        if (data === "[DONE]") break;
        const event = expectShape(eventShape, parseJson(data));
        switch (event.type) {
          case "response.output_text.delta":
          case "response.refusal.delta":
            if (typeof event["delta"] === "string") yield { type: "text", delta: event["delta"] };
            break;
          case "response.output_item.done":
            finished.push(event["item"]);
            break;
          case "response.completed":
          case "response.incomplete": {
            const final = expectShape(responseShape, event["response"]);
            const output = final.output?.length ? final.output : finished;
            yield { type: "done", response: this.toResponse({ ...final, output }) };
            return;
          }
          case "response.failed": {
            const failed = expectShape(responseShape, event["response"]);
            throw serverFailure(failed.error, this.endpoint);
          }
          case "error":
            throw serverFailure(expectShape(errorShape, event["error"] ?? event), this.endpoint);
        }
      }
      throw incompleteStream();
    } finally {
      deadline.clear();
    }
  }

  private body(request: ModelRequest, stream: boolean) {
    // Strict mode requires every argument to be required. They are validated here instead.
    const tools = request.tools.map((tool) => ({ type: "function", ...tool, strict: false }));
    return {
      model: this.model,
      instructions: request.instructions,
      input: request.messages.flatMap((message) => this.toInput(message)),
      tools: tools.length ? tools : undefined,
      temperature: request.temperature,
      max_output_tokens: request.maxOutputTokens,
      // Nothing is kept on the server, so reasoning travels with the conversation, encrypted.
      store: false,
      include: ["reasoning.encrypted_content"],
      stream,
    };
  }

  private toInput(message: Message): unknown[] {
    switch (message.role) {
      case "user":
        return [{ role: "user", content: message.content }];
      case "tool":
        return [
          { type: "function_call_output", call_id: message.toolCallId, output: message.content },
        ];
      case "assistant": {
        const replay = this.replayable(message.providerState);
        if (replay) return replay;
        const text = message.content ? [{ role: "assistant", content: message.content }] : [];
        const calls = (message.toolCalls ?? []).map((call) => ({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        }));
        return [...text, ...calls];
      }
    }
  }

  /** Our own output items, sent back untouched because they carry the model's reasoning. */
  private replayable(state: ProviderState | undefined): unknown[] | undefined {
    if (state?.provider !== this.id) return undefined;
    const parsed = replayShape.safeParse(state.data);
    return parsed.success && parsed.data.model === this.model ? parsed.data.items : undefined;
  }

  private toResponse(raw: unknown): ModelResponse {
    const reply = expectShape(responseShape, raw);
    if (reply.error || reply.status === "failed") throw serverFailure(reply.error, this.endpoint);

    let content = "";
    const toolCalls: ToolCall[] = [];
    const items = reply.output ?? [];
    for (const item of items) {
      if (item.type === "message") {
        for (const part of expectShape(messageItem, item).content) {
          content += part.text ?? part.refusal ?? "";
        }
      } else if (item.type === "function_call") {
        const call = expectShape(callItem, item);
        toolCalls.push({ id: call.call_id, name: call.name, arguments: call.arguments });
      }
    }

    const reason = reply.incomplete_details?.reason;
    let finishReason: FinishReason = toolCalls.length ? "tool_calls" : "stop";
    // A reply that was cut short may hold half a tool call, so none of them can be trusted.
    if (reply.status === "incomplete") finishReason = "length";
    if (reason === "content_filter") finishReason = "content_filter";

    const { usage } = reply;
    return {
      content,
      toolCalls,
      finishReason,
      model: reply.model ?? this.model,
      ...(usage && {
        usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens },
      }),
      providerState: { provider: this.id, data: { model: this.model, items } },
    };
  }
}
