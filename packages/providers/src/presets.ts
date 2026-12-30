import { OPENAI_BASE_URL } from "./endpoint.js";

export interface ProviderPreset {
  baseUrl: string;
  api: "responses" | "chat-completions";
  /** The variable holding this service's key. Local servers have none. */
  keyVariable?: string;
  label: string;
}

/** Services that can be picked by name. Any other compatible server works by URL. */
export const PROVIDER_PRESETS = {
  openai: {
    baseUrl: OPENAI_BASE_URL,
    api: "responses",
    keyVariable: "OPENAI_API_KEY",
    label: "OpenAI",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    api: "chat-completions",
    keyVariable: "OPENROUTER_API_KEY",
    label: "OpenRouter",
  },
  groq: {
    baseUrl: "https://api.groq.com/openai/v1",
    api: "chat-completions",
    keyVariable: "GROQ_API_KEY",
    label: "Groq",
  },
  ollama: { baseUrl: "http://localhost:11434/v1", api: "chat-completions", label: "Ollama" },
  lmstudio: { baseUrl: "http://localhost:1234/v1", api: "chat-completions", label: "LM Studio" },
} satisfies Record<string, ProviderPreset>;

export type ProviderName = keyof typeof PROVIDER_PRESETS;

export function isProviderName(name: string): name is ProviderName {
  return Object.hasOwn(PROVIDER_PRESETS, name);
}

/**
 * The keyed service a URL belongs to. Scheme and host must match exactly, so a key
 * can never follow a look-alike address or a plain-http downgrade.
 */
export function serviceAt(baseUrl: string): (ProviderPreset & { name: ProviderName }) | undefined {
  if (!URL.canParse(baseUrl)) return undefined;
  const url = new URL(baseUrl);
  for (const [name, preset] of Object.entries(PROVIDER_PRESETS) as [
    ProviderName,
    ProviderPreset,
  ][]) {
    if (!preset.keyVariable) continue;
    const home = new URL(preset.baseUrl);
    if (url.protocol === home.protocol && url.host === home.host) return { ...preset, name };
  }
  return undefined;
}
