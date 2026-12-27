import { WaossError, type ModelProvider } from "@waoss/core";
import { ChatCompletionsProvider } from "./chat.js";
import type { ProviderOptions } from "./endpoint.js";
import { ResponsesProvider } from "./responses.js";

export type ProviderFactory = (options: ProviderOptions) => ModelProvider;

export class ProviderRegistry {
  private readonly entries = new Map<string, { factory: ProviderFactory; description: string }>();

  register(name: string, factory: ProviderFactory, description = ""): this {
    if (this.entries.has(name)) {
      throw new WaossError("duplicate_provider", `A provider called "${name}" already exists.`);
    }
    this.entries.set(name, { factory, description });
    return this;
  }

  list(): { name: string; description: string }[] {
    return [...this.entries].map(([name, { description }]) => ({ name, description }));
  }

  create(name: string, options: ProviderOptions): ModelProvider {
    const entry = this.entries.get(name);
    if (!entry) {
      const known = [...this.entries.keys()].join(", ");
      throw new WaossError("unknown_provider", `Unknown provider "${name}". Available: ${known}.`);
    }
    return entry.factory(options);
  }
}

/** A new registry holding the built-in adapters. */
export function createProviderRegistry(): ProviderRegistry {
  return new ProviderRegistry()
    .register("responses", (options) => new ResponsesProvider(options), "OpenAI Responses API")
    .register(
      "chat-completions",
      (options) => new ChatCompletionsProvider(options),
      "Chat Completions, for Ollama, vLLM, LM Studio and other compatible servers",
    );
}
