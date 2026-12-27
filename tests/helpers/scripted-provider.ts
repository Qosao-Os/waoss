import type { ModelProvider, ModelRequest, ModelResponse } from "@waoss/core";

type Reply = Partial<ModelResponse>;
type Step = Reply | Error;

/** Plays back a fixed list of replies and remembers what it was asked. */
export class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly model = "scripted-model";
  readonly requests: ModelRequest[] = [];
  private readonly steps: Step[];

  constructor(...steps: Step[]) {
    this.steps = steps;
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const step = this.steps.shift();
    if (!step) throw new Error("The script has no more replies.");
    if (step instanceof Error) throw step;
    const toolCalls = step.toolCalls ?? [];
    return {
      content: "",
      finishReason: toolCalls.length ? "tool_calls" : "stop",
      model: this.model,
      ...step,
      toolCalls,
    };
  }
}

export const say = (content: string): Reply => ({ content });

let nextCall = 0;

export const callTool = (name: string, args: unknown = {}): Reply => ({
  toolCalls: [{ id: `call-${++nextCall}`, name, arguments: JSON.stringify(args) }],
});
