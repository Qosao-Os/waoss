// Write your own provider. This one is a few lines of rules instead of a model, so
// it runs without a network or an API key and shows exactly what the agent sends.
//
//   pnpm tsx examples/custom-provider/index.ts

import { Agent } from "@waoss/agents";
import type { ModelProvider, ModelRequest, ModelResponse } from "@waoss/core";
import { createProviderRegistry } from "@waoss/providers";
import { createBuiltinTools, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";

class DirectoryReporter implements ModelProvider {
  readonly id = "directory-reporter";

  constructor(readonly model: string) {}

  // Implementing stream() as well is optional.
  async generate({ messages }: ModelRequest): Promise<ModelResponse> {
    const last = messages.at(-1);

    // First turn: ask for a tool. The agent runs it and calls us again.
    if (last?.role !== "tool") {
      return {
        content: "",
        toolCalls: [{ id: "call-1", name: "list_directory", arguments: "{}" }],
        finishReason: "tool_calls",
        model: this.model,
      };
    }

    const { entries } = JSON.parse(last.content) as { entries: string[] };
    return {
      content: `This folder has ${entries.length} entries: ${entries.join(", ")}`,
      toolCalls: [],
      finishReason: "stop",
      model: this.model,
    };
  }
}

const providers = createProviderRegistry().register(
  "directory-reporter",
  (options) => new DirectoryReporter(options.model),
);

const workspace = await Workspace.open({ root: process.argv[2] ?? "." });
const agent = new Agent({
  provider: providers.create("directory-reporter", { model: "rules-v1" }),
  tools: new ToolRegistry({ workspace }).register(...createBuiltinTools()),
});

const result = await agent.run("What is in here?");
console.log(result.output);
