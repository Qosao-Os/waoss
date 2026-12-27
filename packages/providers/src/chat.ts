import { randomUUID } from "node:crypto";
import type {
  CallOptions,
  FinishReason,
  Message,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  ModelStreamEvent,
  TokenUsage,
} from "@waoss/core";
import { z } from "zod";
import { isOpenAiUrl, resolveEndpoint, type Endpoint, type ProviderOptions } from "./endpoint.js";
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

const callShape = z.looseObject({
  index: z.number().int().nullish(),
  id: z.string().nullish(),
  function: z
    .looseObject({
      name: z.string().nullish(),
      // The standard says a JSON string. A few servers send the object itself.
      arguments: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish(),
    })
    .nullish(),
});
const turnShape = z.looseObject({
  content: z.string().nullish(),
  refusal: z.string().nullish(),
  tool_calls: z.array(callShape).nullish(),
});
const usageShape = z
  .looseObject({ prompt_tokens: z.number(), completion_tokens: z.number() })
  .nullish();
const completionShape = z.looseObject({
  model: z.string().nullish(),
  choices: z
    .array(z.looseObject({ message: turnShape, finish_reason: z.string().nullish() }))
    .min(1),
  usage: usageShape,
});
const chunkShape = z.looseObject({
  model: z.string().nullish(),
  error: errorShape.nullish(),
  choices: z
    .array(z.looseObject({ delta: turnShape.nullish(), finish_reason: z.string().nullish() }))
    .nullish(),
  usage: usageShape,
});

/** Chat Completions (POST /chat/completions), spoken by most OpenAI-compatible servers. */
export class ChatCompletionsProvider implements ModelProvider {
  readonly id = "chat-completions";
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
      const response = await send(this.endpoint, "/chat/completions", deadline, body);
      return this.fromCompletion(await readJson(response, this.endpoint, deadline));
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
      const response = await send(this.endpoint, "/chat/completions", deadline, body);
      // Some servers ignore "stream" and answer in one piece.
      if (isJson(response)) {
        const reply = this.fromCompletion(await readJson(response, this.endpoint, deadline));
        if (reply.content) yield { type: "text", delta: reply.content };
        yield { type: "done", response: reply };
        return;
      }

      const reply = new Reply();
      let sawEnd = false;
      for await (const data of serverEvents(response, this.endpoint, deadline)) {
        if (data === "[DONE]") {
          sawEnd = true;
          break;
        }
        const chunk = expectShape(chunkShape, parseJson(data));
        if (chunk.error) throw serverFailure(chunk.error, this.endpoint);
        reply.model ??= chunk.model ?? undefined;
        if (chunk.usage) reply.usage = toUsage(chunk.usage);
        const choice = chunk.choices?.[0];
        if (choice?.delta) {
          const delta = reply.add(choice.delta);
          if (delta) yield { type: "text", delta };
        }
        if (choice?.finish_reason) reply.finish = choice.finish_reason;
      }
      // A connection that simply drops must not pass for a finished answer.
      if (!sawEnd && !reply.finish) throw incompleteStream();
      yield { type: "done", response: reply.toResponse(this.model) };
    } finally {
      deadline.clear();
    }
  }

  private body(request: ModelRequest, stream: boolean) {
    const system = request.instructions ? [{ role: "system", content: request.instructions }] : [];
    const tools = request.tools.map((tool) => ({ type: "function", function: tool }));
    // OpenAI renamed this field. Most compatible servers still expect the old name.
    const limitField = isOpenAiUrl(this.endpoint.baseUrl) ? "max_completion_tokens" : "max_tokens";
    return {
      model: this.model,
      messages: [...system, ...request.messages.map(toChatMessage)],
      tools: tools.length ? tools : undefined,
      temperature: request.temperature,
      [limitField]: request.maxOutputTokens,
      stream,
      stream_options: stream ? { include_usage: true } : undefined,
    };
  }

  private fromCompletion(raw: unknown): ModelResponse {
    // Some gateways answer 200 and put the failure in the body.
    const { error } = expectShape(z.looseObject({ error: errorShape.nullish() }), raw);
    if (error) throw serverFailure(error, this.endpoint);
    const completion = expectShape(completionShape, raw);
    const choice = completion.choices[0]!;
    const reply = new Reply();
    // In a complete message every entry is its own call.
    const calls = choice.message.tool_calls?.map((call, index) => ({ ...call, index }));
    reply.add({ ...choice.message, tool_calls: calls });
    reply.finish = choice.finish_reason ?? undefined;
    reply.model = completion.model ?? undefined;
    if (completion.usage) reply.usage = toUsage(completion.usage);
    return reply.toResponse(this.model);
  }
}

/** Collects a reply, whether it arrives in one piece or as many fragments. */
class Reply {
  finish: string | undefined;
  model: string | undefined;
  usage: TokenUsage | undefined;
  private content = "";
  private readonly calls = new Map<number, { id: string; name: string; arguments: string }>();
  private current = -1;

  /** Returns the text this piece added. */
  add(turn: z.infer<typeof turnShape>): string {
    const text = turn.content ?? turn.refusal ?? "";
    this.content += text;
    for (const part of turn.tool_calls ?? []) this.addCall(part);
    return text;
  }

  toResponse(requestedModel: string): ModelResponse {
    const toolCalls = [...this.calls.values()].map((call) => ({
      ...call,
      id: call.id || `call_${randomUUID()}`,
    }));
    let finishReason: FinishReason = toolCalls.length ? "tool_calls" : "unknown";
    if (this.finish === "stop" && !toolCalls.length) finishReason = "stop";
    if (this.finish === "length" || this.finish === "content_filter") finishReason = this.finish;
    return {
      content: this.content,
      toolCalls,
      finishReason,
      model: this.model ?? requestedModel,
      ...(this.usage && { usage: this.usage }),
    };
  }

  private addCall(part: z.infer<typeof callShape>): void {
    // Without an index, a new id starts a new call and anything else continues the last one.
    const isNew = this.current < 0 || (part.id && part.id !== this.calls.get(this.current)?.id);
    this.current = part.index ?? (isNew ? this.calls.size : this.current);
    const call = this.calls.get(this.current) ?? { id: "", name: "", arguments: "" };
    this.calls.set(this.current, call);

    if (part.id) call.id = part.id;
    if (part.function?.name) call.name = part.function.name;
    const args = part.function?.arguments;
    if (args) call.arguments += typeof args === "string" ? args : JSON.stringify(args);
  }
}

function toUsage(usage: { prompt_tokens: number; completion_tokens: number }): TokenUsage {
  return { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
}

function toChatMessage(message: Message) {
  switch (message.role) {
    case "user":
      return { role: "user", content: message.content };
    case "tool":
      return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    case "assistant": {
      const calls = message.toolCalls?.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
      if (!calls?.length) return { role: "assistant", content: message.content };
      return { role: "assistant", content: message.content || null, tool_calls: calls };
    }
  }
}
