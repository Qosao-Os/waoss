import { printable } from "@waoss/core";
import { listModels, PROVIDER_PRESETS, requireApiKey, type ProviderPreset } from "@waoss/providers";
import { line, type CliIO } from "../io.js";
import { createRegistry, openProject, settingsFor, type GlobalFlags } from "../project.js";

export async function showProviders(flags: GlobalFlags, io: CliIO): Promise<number> {
  const project = await openProject(flags, io);
  const settings = settingsFor(flags, project, io.env);
  for (const [name, preset] of Object.entries(PROVIDER_PRESETS) as [string, ProviderPreset][]) {
    const marker = name === settings.provider ? "*" : " ";
    const key = !preset.keyVariable
      ? "no key needed"
      : `${preset.keyVariable} ${io.env[preset.keyVariable] ? "set" : "not set"}`;
    line(io.stdout, `${marker} ${name.padEnd(12)}${preset.baseUrl.padEnd(32)}${key}`);
  }
  line(io.stdout, "  Any other OpenAI-compatible server: --base-url");
  line(io.stdout);
  line(io.stdout, `endpoint  ${printable(settings.baseUrl)}`);
  line(io.stdout, `adapter   ${printable(settings.api)}`);
  line(io.stdout, `model     ${printable(settings.model ?? "(not set)")}`);
  const key = settings.apiKey ? "set" : `not set (${settings.keyVariable})`;
  line(io.stdout, `API key   ${key}`);
  return 0;
}

export async function showModels(flags: GlobalFlags, io: CliIO): Promise<number> {
  const project = await openProject(flags, io);
  const settings = settingsFor(flags, project, io.env);
  requireApiKey(settings);
  const models = await listModels(settings);
  if (models.length === 0) line(io.stderr, "The server reported no models.");
  for (const id of models) line(io.stdout, printable(id));
  return 0;
}

export async function showTools(flags: GlobalFlags, io: CliIO): Promise<number> {
  const project = await openProject(flags, io);
  const registry = createRegistry(project, flags, io);
  const row = (name: string, permission: string, rule: string, description: string) =>
    line(io.stdout, `${name.padEnd(28)}${permission.padEnd(12)}${rule.padEnd(7)}${description}`);

  row("NAME", "PERMISSION", "RULE", "DESCRIPTION");
  for (const tool of registry.list()) {
    const rule = registry.ruleFor(tool.permission);
    row(tool.name, tool.permission, rule, printable(tool.description));
  }
  if (!project.config.testCommand) {
    line(io.stdout, "\nrun_tests appears once testCommand is set in waoss.config.json.");
  }
  if (!project.github) {
    line(io.stdout, 'GitHub tools appear when "origin" points at github.com.');
  }
  return 0;
}
