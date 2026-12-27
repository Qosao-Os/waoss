import { Agent, ELIDED, type AgentOptions } from "@waoss/agents";
import {
  ProviderError,
  type AgentEvent,
  type Message,
  type ModelProvider,
  type ToolRuntime,
} from "@waoss/core";
import { describe, expect, it } from "vitest";
import { callTool, say, ScriptedProvider } from "./helpers/scripted-provider.js";

/** One tool that echoes its arguments, and one that always fails. */
const tools: ToolRuntime = {
  specs: () => [{ name: "echo", description: "Echo.", parameters: { type: "object" } }],
  async run(call) {
    if (call.name === "echo") return { ok: true, output: JSON.parse(call.arguments) };
    return { ok: false, error: { code: "broken", message: "It broke." } };
  },
};

const agentWith = (provider: ModelProvider, extra: Partial<AgentOptions> = {}) =>
  new Agent({ provider, tools, ...extra });

const toolResults = (messages: readonly Message[]) =>
  messages.filter((message) => message.role === "tool");

/** A provider that never answers, to test cancellation and timeouts. */
const silent: ModelProvider = {
  id: "silent",
  model: "silent",
  generate: () => new Promise(() => {}),
};

const busy = (retryAfterMs = 0) =>
  new ProviderError("provider_rate_limited", "busy", { retryable: true, retryAfterMs });

describe("the agent loop", () => {
  it("runs the tool the model asks for and sends the result back", async () => {
    const provider = new ScriptedProvider(callTool("echo", { word: "hi" }), say("It said hi."));
    const result = await agentWith(provider).run("say hi");

    expect(result).toMatchObject({ status: "completed", output: "It said hi.", iterations: 2 });
    expect(result.toolCalls).toMatchObject([{ name: "echo", ok: true }]);
    expect(provider.requests[1]?.messages.at(-1)).toMatchObject({
      role: "tool",
      content: '{"word":"hi"}',
      isError: false,
    });
  });

  it("tells the model when a tool fails, and carries on", async () => {
    const provider = new ScriptedProvider(callTool("explode"), say("That did not work."));
    const result = await agentWith(provider).run("try it");

    expect(result.status).toBe("completed");
    expect(toolResults(result.messages)).toMatchObject([
      { isError: true, content: '{"error":{"code":"broken","message":"It broke."}}' },
    ]);
  });

  it("can carry a conversation into the next run", async () => {
    const provider = new ScriptedProvider(say("First."), say("Second."));
    const agent = agentWith(provider);
    const first = await agent.run("one");
    await agent.run("two", { history: first.messages });

    expect(provider.requests[1]?.messages).toMatchObject([
      { role: "user", content: "one" },
      { role: "assistant", content: "First." },
      { role: "user", content: "two" },
    ]);
  });

  it("adds up the tokens the provider reports", async () => {
    const usage = { inputTokens: 10, outputTokens: 2 };
    const provider = new ScriptedProvider({ ...callTool("echo"), usage }, { ...say("ok"), usage });

    expect((await agentWith(provider).run("x")).usage).toEqual({
      inputTokens: 20,
      outputTokens: 4,
    });
  });

  it("reports progress as events", async () => {
    const provider = new ScriptedProvider(callTool("echo"), say("Done."));
    const events: AgentEvent["type"][] = [];
    await agentWith(provider).run("x", { onEvent: (event) => events.push(event.type) });

    expect(events).toEqual([
      "run_started",
      "model_request",
      "model_response",
      "tool_started",
      "tool_finished",
      "model_request",
      "text_delta",
      "model_response",
      "run_finished",
    ]);
  });
});

describe("limits", () => {
  it("stops a model that never stops calling tools", async () => {
    const provider = new ScriptedProvider(...Array.from({ length: 10 }, () => callTool("echo")));
    const result = await agentWith(provider, { limits: { maxIterations: 3 } }).run("loop");

    expect(result).toMatchObject({ status: "limit_reached", limit: "iterations", iterations: 3 });
    expect(provider.requests).toHaveLength(3);
  });

  it("will not exceed the tool call limit, and still answers the skipped calls", async () => {
    const two = {
      toolCalls: [
        { id: "a", name: "echo", arguments: "{}" },
        { id: "b", name: "echo", arguments: "{}" },
      ],
    };
    const provider = new ScriptedProvider(two);
    const result = await agentWith(provider, { limits: { maxToolCalls: 1 } }).run("x");

    expect(result).toMatchObject({ limit: "tool_calls", toolCalls: [] });
    expect(toolResults(result.messages).map((message) => message.toolCallId)).toEqual(["a", "b"]);
  });

  it("does not run tool calls from a reply that was cut off", async () => {
    const provider = new ScriptedProvider({ ...callTool("echo"), finishReason: "length" });
    const result = await agentWith(provider).run("x");

    expect(result).toMatchObject({ limit: "output_length", toolCalls: [] });
    expect(toolResults(result.messages)).toMatchObject([{ isError: true }]);
  });

  it("drops the oldest tool output to stay within the context limit", async () => {
    const provider = new ScriptedProvider(
      callTool("echo", { blob: "a".repeat(600) }),
      callTool("echo", { blob: "b".repeat(600) }),
      say("ok"),
    );
    // Room for one of the two large results, not both.
    const result = await agentWith(provider, { limits: { maxContextChars: 2500 } }).run("x");

    expect(result.status).toBe("completed");
    const [first, second] = toolResults(provider.requests[2]!.messages);
    expect(first?.content).toBe(ELIDED);
    expect(second?.content).toContain("bbbb");
    // Only the request is trimmed. The result keeps everything.
    expect(toolResults(result.messages)[0]?.content).toContain("aaaa");
  });

  it("stops when the conversation cannot be made to fit", async () => {
    const provider = new ScriptedProvider(say("never sent"));
    const agent = agentWith(provider, { limits: { maxContextChars: 100 } });
    const result = await agent.run("a".repeat(500));

    expect(result).toMatchObject({ limit: "context_size", iterations: 0 });
    expect(provider.requests).toHaveLength(0);
  });

  it("shortens very large tool results and says so", async () => {
    const provider = new ScriptedProvider(callTool("echo", { blob: "z".repeat(100) }), say("ok"));
    const result = await agentWith(provider, { limits: { maxToolResultChars: 20 } }).run("x");

    expect(toolResults(result.messages)[0]?.content).toContain("[truncated: ");
  });

  it("rejects limits that make no sense", () => {
    const provider = new ScriptedProvider();
    expect(() => agentWith(provider, { limits: { maxIterations: 0 } })).toThrow("maxIterations");
    expect(() => agentWith(provider, { limits: { timeoutMs: 1.5 } })).toThrow("timeoutMs");
  });
});

describe("failures", () => {
  it("retries a temporary provider error", async () => {
    const provider = new ScriptedProvider(busy(), busy(), say("Third time lucky."));
    const result = await agentWith(provider).run("x");

    expect(result).toMatchObject({ status: "completed", iterations: 1 });
    expect(provider.requests).toHaveLength(3);
  });

  it("gives up after maxRetries", async () => {
    const provider = new ScriptedProvider(busy(), busy(), say("too late"));
    const result = await agentWith(provider, { limits: { maxRetries: 1 } }).run("x");

    expect(result).toMatchObject({
      status: "failed",
      error: { code: "provider_rate_limited" },
    });
    expect(provider.requests).toHaveLength(2);
  });

  it("does not retry what will never work", async () => {
    const denied = new ProviderError("provider_auth", "bad key");
    const provider = new ScriptedProvider(denied, say("unreachable"));

    expect(await agentWith(provider).run("x")).toMatchObject({ status: "failed" });
    expect(provider.requests).toHaveLength(1);
  });

  it("fails rather than retrying when asked to wait for minutes", async () => {
    const provider = new ScriptedProvider(busy(10 * 60_000), say("unreachable"));

    expect(await agentWith(provider).run("x")).toMatchObject({ status: "failed" });
    expect(provider.requests).toHaveLength(1);
  });

  it("can be cancelled while waiting for the model", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    const result = await agentWith(silent).run("x", { signal: abort.signal });

    expect(result).toMatchObject({ status: "cancelled", error: { code: "cancelled" } });
  });

  it("does not call the model if already cancelled", async () => {
    const provider = new ScriptedProvider(say("no"));
    const result = await agentWith(provider).run("x", { signal: AbortSignal.abort() });

    expect(result.status).toBe("cancelled");
    expect(provider.requests).toHaveLength(0);
  });

  it("times out", async () => {
    const result = await agentWith(silent, { limits: { timeoutMs: 30 } }).run("x");

    expect(result).toMatchObject({ status: "timed_out", error: { code: "timeout" } });
  });

  it("leaves a usable history when cancelled during a tool call", async () => {
    const abort = new AbortController();
    const hangs: ToolRuntime = {
      specs: () => [],
      run: () => {
        setTimeout(() => abort.abort(), 10);
        return new Promise(() => {});
      },
    };
    const provider = new ScriptedProvider(callTool("echo"));
    const result = await agentWith(provider, { tools: hangs }).run("x", { signal: abort.signal });

    expect(result.status).toBe("cancelled");
    expect(result.messages.at(-1)).toMatchObject({ role: "tool", isError: true });
  });
});
