import {
  REDACTED,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
} from "@waoss/core";
import {
  ChatCompletionsProvider,
  createProvider,
  createProviderRegistry,
  listModels,
  resolveSettings,
  ResponsesProvider,
} from "@waoss/providers";
import { afterEach, describe, expect, it } from "vitest";
import { closeServers, fakeServer, json, stall, stream } from "./helpers/fake-server.js";

afterEach(closeServers);

const request: ModelRequest = {
  instructions: "Be brief.",
  messages: [{ role: "user", content: "hi" }],
  tools: [{ name: "echo", description: "Echo.", parameters: { type: "object" } }],
};

const chat = (baseUrl: string, apiKey?: string) =>
  new ChatCompletionsProvider({ model: "m", baseUrl, apiKey });
const responses = (baseUrl: string) => new ResponsesProvider({ model: "m", baseUrl });

async function collect(events: AsyncIterable<ModelStreamEvent>) {
  let text = "";
  let response: ModelResponse | undefined;
  for await (const event of events) {
    if (event.type === "text") text += event.delta;
    else response = event.response;
  }
  return { text, response: response! };
}

const delta = (value: unknown, finish: string | null = null) => ({
  choices: [{ delta: value, finish_reason: finish }],
});

describe("chat completions", () => {
  it("sends the conversation and tools the way the API expects", async () => {
    const server = await fakeServer(json({ choices: [{ message: { content: "hey" } }] }));
    await chat(server.url, "local-key").generate({
      ...request,
      messages: [
        ...request.messages,
        { role: "assistant", content: "", toolCalls: [{ id: "a", name: "echo", arguments: "{}" }] },
        { role: "tool", toolCallId: "a", name: "echo", content: "{}", isError: false },
      ],
    });

    const [sent] = server.requests;
    expect(sent?.path).toBe("/v1/chat/completions");
    expect(sent?.headers.authorization).toBe("Bearer local-key");
    expect(sent?.body).toMatchObject({
      model: "m",
      stream: false,
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "hi" },
        { role: "assistant", content: null, tool_calls: [{ id: "a", type: "function" }] },
        { role: "tool", tool_call_id: "a", content: "{}" },
      ],
      tools: [{ type: "function", function: { name: "echo" } }],
    });
  });

  it("puts streamed text and tool call fragments back together", async () => {
    const server = await fakeServer(
      stream(
        delta({ content: "Let me " }),
        delta({ content: "look." }),
        delta({ tool_calls: [{ index: 0, id: "a", function: { name: "echo", arguments: "" } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '{"wo' } }] }),
        delta({ tool_calls: [{ index: 1, id: "b", function: { name: "echo" } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'rd":1}' } }] }),
        delta({ tool_calls: [{ index: 1, function: { arguments: "{}" } }] }, "tool_calls"),
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
        "[DONE]",
      ),
    );
    const { text, response } = await collect(chat(server.url).stream(request));

    expect(text).toBe("Let me look.");
    expect(response).toMatchObject({
      finishReason: "tool_calls",
      usage: { inputTokens: 7, outputTokens: 3 },
      toolCalls: [
        { id: "a", name: "echo", arguments: '{"word":1}' },
        { id: "b", name: "echo", arguments: "{}" },
      ],
    });
  });

  it("copes with servers that leave out ids and indexes", async () => {
    const calls = [
      { function: { name: "echo", arguments: { n: 1 } } },
      { function: { name: "echo" } },
    ];
    const server = await fakeServer(
      json({ choices: [{ message: { tool_calls: calls }, finish_reason: "stop" }] }),
    );
    const { toolCalls, finishReason } = await chat(server.url).generate(request);

    expect(finishReason).toBe("tool_calls");
    expect(toolCalls.map((call) => call.arguments)).toEqual(['{"n":1}', ""]);
    expect(new Set(toolCalls.map((call) => call.id)).size).toBe(2);
  });

  it("accepts a plain reply from a server that ignores stream: true", async () => {
    const server = await fakeServer(json({ choices: [{ message: { content: "all at once" } }] }));

    expect((await collect(chat(server.url).stream(request))).text).toBe("all at once");
  });

  it("does not mistake a dropped connection for a finished answer", async () => {
    const server = await fakeServer(stream(delta({ content: "I was about to" })));

    await expect(collect(chat(server.url).stream(request))).rejects.toMatchObject({
      code: "provider_stream",
      retryable: true,
    });
  });

  it("reports an error sent in the middle of a stream", async () => {
    // With a code, without one, and as a bare string: all seen in the wild.
    for (const error of [
      { message: "model crashed", code: 500 },
      { message: "model crashed" },
      "model crashed",
    ]) {
      const server = await fakeServer(stream({ error }));
      await expect(collect(chat(server.url).stream(request))).rejects.toThrow("model crashed");
    }
  });

  it("reports an error that comes with a 200", async () => {
    const server = await fakeServer(json({ error: { message: "no such model" } }));

    await expect(chat(server.url).generate(request)).rejects.toThrow("no such model");
  });
});

describe("responses API", () => {
  const reply = (output: unknown[], extra = {}) => ({ status: "completed", output, ...extra });
  const reasoning = { type: "reasoning", id: "rs_1", encrypted_content: "sealed" };
  const functionCall = { type: "function_call", call_id: "c1", name: "echo", arguments: "{}" };

  it("sends instructions and tools, and asks the server to store nothing", async () => {
    const server = await fakeServer(json(reply([])));
    await responses(server.url).generate(request);

    expect(server.requests[0]?.path).toBe("/v1/responses");
    expect(server.requests[0]?.body).toMatchObject({
      instructions: "Be brief.",
      input: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", name: "echo", strict: false }],
      store: false,
    });
  });

  it("hands its own reasoning items back with the tool result", async () => {
    const server = await fakeServer(json(reply([reasoning, functionCall])), json(reply([])));
    const provider = responses(server.url);
    const first = await provider.generate(request);
    expect(first).toMatchObject({ finishReason: "tool_calls", toolCalls: [{ id: "c1" }] });

    await provider.generate({
      ...request,
      messages: [
        ...request.messages,
        { role: "assistant", ...first },
        { role: "tool", toolCallId: "c1", name: "echo", content: "{}", isError: false },
      ],
    });
    expect(server.requests[1]?.body).toMatchObject({
      input: [
        { role: "user" },
        reasoning,
        functionCall,
        { type: "function_call_output", call_id: "c1", output: "{}" },
      ],
    });
  });

  it("rebuilds turns that another provider produced", async () => {
    const server = await fakeServer(json(reply([])));
    await responses(server.url).generate({
      ...request,
      messages: [
        {
          role: "assistant",
          content: "Checking.",
          toolCalls: [{ id: "c9", name: "echo", arguments: "{}" }],
          providerState: { provider: "something-else", data: {} },
        },
      ],
    });

    expect(server.requests[0]?.body).toMatchObject({
      input: [
        { role: "assistant", content: "Checking." },
        { type: "function_call", call_id: "c9" },
      ],
    });
  });

  it("streams text and takes the result from the final event", async () => {
    const message = { type: "message", content: [{ type: "output_text", text: "Hello" }] };
    const server = await fakeServer(
      stream(
        { type: "response.created" },
        { type: "response.output_text.delta", delta: "Hel" },
        { type: "response.output_text.delta", delta: "lo" },
        { type: "response.output_item.done", item: message },
        // Some servers leave the output out of the last event.
        { type: "response.completed", response: { status: "completed", output: [] } },
      ),
    );
    const { text, response } = await collect(responses(server.url).stream(request));

    expect(text).toBe("Hello");
    expect(response).toMatchObject({ content: "Hello", finishReason: "stop" });
  });

  it("marks an incomplete reply as cut off", async () => {
    const incomplete = reply([functionCall], {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    });
    const server = await fakeServer(json(incomplete));

    expect((await responses(server.url).generate(request)).finishReason).toBe("length");
  });

  it("reports an error event", async () => {
    const server = await fakeServer(stream({ type: "error", message: "something broke" }));

    await expect(collect(responses(server.url).stream(request))).rejects.toMatchObject({
      code: "provider_failed",
      message: "something broke",
    });
  });

  it("reports a failed response", async () => {
    const failed = { status: "failed", error: { code: "server_error", message: "overloaded" } };
    const server = await fakeServer(stream({ type: "response.failed", response: failed }));

    await expect(collect(responses(server.url).stream(request))).rejects.toMatchObject({
      message: "overloaded",
      retryable: true,
    });
  });
});

describe("errors", () => {
  const failure = async (status: number, body: unknown, headers = {}) => {
    const server = await fakeServer(json(body, status, headers));
    return chat(server.url).generate(request);
  };

  it("marks rate limits and server errors as worth retrying", async () => {
    const limited = failure(429, { error: { message: "slow down" } }, { "retry-after": "2" });
    await expect(limited).rejects.toMatchObject({
      code: "provider_rate_limited",
      retryable: true,
      retryAfterMs: 2000,
    });
    await expect(failure(503, {})).rejects.toMatchObject({ retryable: true });
  });

  it("does not retry a bad key or an empty account", async () => {
    await expect(failure(401, { error: { message: "no" } })).rejects.toMatchObject({
      code: "provider_auth",
      retryable: false,
    });
    const broke = { error: { message: "quota", code: "insufficient_quota" } };
    await expect(failure(429, broke)).rejects.toMatchObject({ retryable: false });
  });

  it("never repeats the API key, even when the server does", async () => {
    const key = "key-abc123-do-not-print";
    const server = await fakeServer(json({ error: { message: `bad key: ${key}` } }, 401));

    await expect(chat(server.url, key).generate(request)).rejects.toThrow(`bad key: ${REDACTED}`);
  });

  it("gives up on a server that goes quiet", async () => {
    const server = await fakeServer(stall(delta({ content: "..." })));
    const provider = new ChatCompletionsProvider({
      model: "m",
      baseUrl: server.url,
      timeoutMs: 100,
    });

    await expect(collect(provider.stream(request))).rejects.toMatchObject({
      code: "provider_timeout",
    });
  });

  it("stops when the caller cancels", async () => {
    const server = await fakeServer(stall());
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error("stop")), 30);
    const events = chat(server.url).stream(request, { signal: abort.signal });

    await expect(collect(events)).rejects.toThrow("stop");
  });

  it("says when the server cannot be reached", async () => {
    // Nothing listens on port 9 ("discard") on a normal machine.
    const provider = chat("http://127.0.0.1:9/v1");

    await expect(provider.generate(request)).rejects.toMatchObject({ code: "provider_network" });
  });
});

describe("settings", () => {
  it("uses the Responses API for OpenAI and chat completions elsewhere", () => {
    expect(resolveSettings({})).toMatchObject({ api: "responses" });
    expect(resolveSettings({ WAOSS_BASE_URL: "http://localhost:11434/v1" })).toMatchObject({
      api: "chat-completions",
    });
  });

  it("keeps each key with its own server", () => {
    const env = { OPENAI_API_KEY: "openai-key", WAOSS_API_KEY: "other-key" };

    expect(resolveSettings(env).apiKey).toBe("openai-key");
    expect(resolveSettings(env, { baseUrl: "https://example.com/v1" }).apiKey).toBe("other-key");
    // A key for another server never falls through to OpenAI.
    expect(resolveSettings({ WAOSS_API_KEY: "other-key" }).apiKey).toBeUndefined();
    // Nor does the OpenAI key follow a look-alike host.
    const lookalike = { OPENAI_API_KEY: "openai-key" };
    for (const baseUrl of ["https://api.openai.com.evil.test/v1", "http://api.openai.com/v1"]) {
      expect(resolveSettings(lookalike, { baseUrl }).apiKey).toBeUndefined();
    }
  });

  it("will not send a key over plain http to another machine", () => {
    const remote = { model: "m", apiKey: "k", baseUrl: "http://models.internal/v1" };

    expect(() => new ChatCompletionsProvider(remote)).toThrow("without TLS");
    expect(() => new ChatCompletionsProvider({ ...remote, allowInsecureHttp: true })).not.toThrow();
    for (const baseUrl of ["http://localhost:1234/v1", "http://127.0.0.1/v1", "http://[::1]/v1"]) {
      expect(() => new ChatCompletionsProvider({ ...remote, baseUrl })).not.toThrow();
    }
  });

  it("rejects base URLs that hide things", () => {
    for (const baseUrl of [
      "ftp://x/v1",
      "https://user:pass@x/v1",
      "https://x/v1?k=1",
      "nonsense",
    ]) {
      expect(() => new ChatCompletionsProvider({ model: "m", baseUrl })).toThrow();
    }
  });

  it("explains what is missing", () => {
    expect(() => createProvider(resolveSettings({}))).toThrow("No model set");
    expect(() => createProvider(resolveSettings({ WAOSS_MODEL: "m" }))).toThrow("OPENAI_API_KEY");
  });

  it("lets you register a provider of your own", () => {
    const mine = { id: "mine", model: "m", generate: async () => ({}) as ModelResponse };
    const registry = createProviderRegistry().register("mine", () => mine);

    expect(registry.create("mine", { model: "m" })).toBe(mine);
    expect(() => registry.register("mine", () => mine)).toThrow("already exists");
    expect(() => registry.create("nope", { model: "m" })).toThrow("Available: responses");
  });
});

describe("listModels", () => {
  it("returns the ids, sorted", async () => {
    const server = await fakeServer(json({ data: [{ id: "zeta" }, { id: "alpha" }] }));

    expect(await listModels({ baseUrl: server.url })).toEqual(["alpha", "zeta"]);
    expect(server.requests[0]?.path).toBe("/v1/models");
  });
});
