import { printable, WaossError } from "@waoss/core";
import { isProviderName, PROVIDER_PRESETS, type ProviderPreset } from "@waoss/providers";
import { line, type CliIO } from "../io.js";
import type { GlobalFlags } from "../project.js";
import { loadUserConfig, saveUserConfig } from "../user-config.js";

/** `waoss use <provider> [model]`: saved in your own settings, for every project. */
export async function use(
  provider: string | undefined,
  model: string | undefined,
  flags: GlobalFlags,
  io: CliIO,
): Promise<number> {
  const user = await loadUserConfig(io.env);
  if (provider === undefined) {
    const current = user.provider ?? (user.baseUrl ? user.baseUrl : "openai (default)");
    line(io.stdout, printable(`provider  ${current}`));
    line(io.stdout, printable(`model     ${user.model ?? "(not set)"}`));
    return 0;
  }

  if (provider === "custom") {
    if (!flags.baseUrl) {
      throw new WaossError("missing_url", "Give the server's address with --base-url.");
    }
    const { provider: _provider, api: _api, ...rest } = user;
    await saveUserConfig(io.env, {
      ...rest,
      baseUrl: flags.baseUrl,
      model: model ?? flags.model,
    });
  } else {
    if (!isProviderName(provider)) {
      const known = [...Object.keys(PROVIDER_PRESETS), "custom"].join(", ");
      throw new WaossError("unknown_provider", `Unknown provider "${provider}". Choose: ${known}.`);
    }
    const { baseUrl: _baseUrl, api: _api, model: saved, ...rest } = user;
    const kept = user.provider === provider ? saved : undefined;
    const chosen = model ?? flags.model ?? kept;
    await saveUserConfig(io.env, { ...rest, provider, ...(chosen && { model: chosen }) });
  }

  line(io.stdout, printable(`Now using ${provider}.`));
  if (isProviderName(provider)) {
    const preset: ProviderPreset = PROVIDER_PRESETS[provider];
    if (preset.keyVariable && !io.env[preset.keyVariable]) {
      line(io.stdout, `Set ${preset.keyVariable} before running a task.`);
    }
  }
  if (!(await loadUserConfig(io.env)).model) {
    line(
      io.stdout,
      "Pick a model: `waoss models` lists them, then `waoss use <provider> <model>`.",
    );
  }
  return 0;
}
