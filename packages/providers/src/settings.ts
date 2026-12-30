import { WaossError, type ModelProvider } from "@waoss/core";
import { OPENAI_BASE_URL, type ProviderOptions } from "./endpoint.js";
import { isProviderName, PROVIDER_PRESETS, serviceAt, type ProviderPreset } from "./presets.js";
import { createProviderRegistry, type ProviderRegistry } from "./registry.js";

export interface ProviderSettings extends Omit<ProviderOptions, "model"> {
  /** Which adapter to use: a name known to the registry. */
  api: string;
  model: string | undefined;
  baseUrl: string;
  /** A preset name, or "custom". */
  provider: string;
  /** The variable the key is expected in, for messages. */
  keyVariable: string;
}

export interface SettingsOverrides {
  model?: string | undefined;
  api?: string | undefined;
  baseUrl?: string | undefined;
  provider?: string | undefined;
}

/**
 * Works out where requests go and with which key. An address wins over a provider
 * name, and what you asked for explicitly wins over the environment.
 */
export function resolveSettings(
  env: NodeJS.ProcessEnv,
  overrides: SettingsOverrides = {},
): ProviderSettings {
  const custom = overrides.baseUrl || (overrides.provider ? undefined : env["WAOSS_BASE_URL"]);
  const name = overrides.provider || (custom ? undefined : env["WAOSS_PROVIDER"]) || undefined;
  if (name !== undefined && !isProviderName(name)) {
    const known = Object.keys(PROVIDER_PRESETS).join(", ");
    throw new WaossError("unknown_provider", `Unknown provider "${name}". Available: ${known}.`);
  }
  const preset: ProviderPreset | undefined = name ? PROVIDER_PRESETS[name] : undefined;
  const baseUrl = custom || preset?.baseUrl || OPENAI_BASE_URL;
  const service = serviceAt(baseUrl);
  // Each key stays with its server. WAOSS_API_KEY only goes to a server you named
  // by address yourself, never to one picked by provider name or the default.
  const own = service?.keyVariable ? env[service.keyVariable] : undefined;
  const key = own || (custom ? env["WAOSS_API_KEY"] : undefined);
  const chosenApi = overrides.api || (overrides.provider ? undefined : env["WAOSS_API"]);

  return {
    baseUrl,
    provider: service?.name ?? name ?? "custom",
    api:
      chosenApi || preset?.api || (service?.name === "openai" ? "responses" : "chat-completions"),
    model: overrides.model || env["WAOSS_MODEL"] || undefined,
    apiKey: key?.trim() || undefined,
    keyVariable: service?.keyVariable ?? "WAOSS_API_KEY",
    allowInsecureHttp: env["WAOSS_ALLOW_INSECURE_HTTP"] === "1",
  };
}

export function createProvider(
  settings: ProviderSettings,
  registry: ProviderRegistry = createProviderRegistry(),
): ModelProvider {
  const { api, model, provider: _provider, keyVariable: _keyVariable, ...options } = settings;
  if (!model) {
    throw new WaossError("missing_model", "No model set. Use -m, WAOSS_MODEL, or `waoss use`.");
  }
  requireApiKey(settings);
  return registry.create(api, { ...options, model });
}

export function requireApiKey(settings: ProviderSettings): void {
  if (serviceAt(settings.baseUrl) && !settings.apiKey) {
    throw new WaossError(
      "missing_api_key",
      `Set ${settings.keyVariable} to use ${new URL(settings.baseUrl).host}, or choose another provider.`,
    );
  }
}
