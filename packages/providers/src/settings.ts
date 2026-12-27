import { WaossError, type ModelProvider } from "@waoss/core";
import { isOpenAiUrl, OPENAI_BASE_URL, type ProviderOptions } from "./endpoint.js";
import { createProviderRegistry, type ProviderRegistry } from "./registry.js";

export interface ProviderSettings extends Omit<ProviderOptions, "model"> {
  /** Which adapter to use: a name known to the registry. */
  api: string;
  model: string | undefined;
  baseUrl: string;
  /** The variable the key is expected in, for messages. */
  keyVariable: "OPENAI_API_KEY" | "WAOSS_API_KEY";
}

export interface SettingsOverrides {
  model?: string | undefined;
  api?: string | undefined;
  baseUrl?: string | undefined;
}

export function resolveSettings(
  env: NodeJS.ProcessEnv,
  overrides: SettingsOverrides = {},
): ProviderSettings {
  const chosen = overrides.baseUrl || env["WAOSS_BASE_URL"];
  const baseUrl = chosen || OPENAI_BASE_URL;
  const openai = isOpenAiUrl(baseUrl);
  // Each key stays with its server. OPENAI_API_KEY only goes to api.openai.com, and
  // WAOSS_API_KEY only to a server you named yourself.
  const key = (openai && env["OPENAI_API_KEY"]) || (chosen ? env["WAOSS_API_KEY"] : undefined);
  return {
    baseUrl,
    api: overrides.api || env["WAOSS_API"] || (openai ? "responses" : "chat-completions"),
    model: overrides.model || env["WAOSS_MODEL"] || undefined,
    apiKey: key?.trim() || undefined,
    keyVariable: openai ? "OPENAI_API_KEY" : "WAOSS_API_KEY",
    allowInsecureHttp: env["WAOSS_ALLOW_INSECURE_HTTP"] === "1",
  };
}

export function createProvider(
  settings: ProviderSettings,
  registry: ProviderRegistry = createProviderRegistry(),
): ModelProvider {
  const { api, model, keyVariable: _keyVariable, ...options } = settings;
  if (!model) {
    throw new WaossError(
      "missing_model",
      'No model set. Use --model, WAOSS_MODEL, or "model" in waoss.config.json.',
    );
  }
  requireApiKey(settings);
  return registry.create(api, { ...options, model });
}

export function requireApiKey(settings: ProviderSettings): void {
  if (isOpenAiUrl(settings.baseUrl) && !settings.apiKey) {
    throw new WaossError(
      "missing_api_key",
      `Set ${settings.keyVariable} to use api.openai.com, or point WAOSS_BASE_URL at another server.`,
    );
  }
}
