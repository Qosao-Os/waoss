import { printable, toErrorInfo } from "@waoss/core";
import { listModels, resolveEndpoint, serviceAt, type ProviderSettings } from "@waoss/providers";
import { findExecutable, isTermux } from "@waoss/tools";
import { CONFIG_FILE } from "../config.js";
import { line, type CliIO } from "../io.js";
import {
  createRegistry,
  isLite,
  openProject,
  settingsFor,
  type GlobalFlags,
  type Project,
} from "../project.js";

type Status = "ok" | "warn" | "fail";
const MARKS: Record<Status, string> = { ok: "✓", warn: "!", fail: "✗" };

export async function doctor(
  flags: GlobalFlags & { online?: boolean },
  io: CliIO,
): Promise<number> {
  let failed = false;
  const report = (status: Status, label: string, detail: string) => {
    failed ||= status === "fail";
    line(io.stdout, `${MARKS[status]} ${label.padEnd(10)}${printable(detail)}`);
  };

  const node = process.versions.node;
  const [major = 0, minor = 0] = node.split(".").map(Number);
  const supported = major > 20 || (major === 20 && minor >= 19);
  report(supported ? "ok" : "fail", "Node.js", supported ? node : `${node}, need 20.19 or newer`);

  let project: Project;
  let settings: ProviderSettings;
  try {
    project = await openProject(flags, io);
    settings = settingsFor(flags, project, io.env);
  } catch (error) {
    report("fail", "Setup", toErrorInfo(error).message);
    return 1;
  }
  report("ok", "Project", project.workspace.root);
  if (project.hasConfig) report("ok", "Config", CONFIG_FILE);
  else report("warn", "Config", "none (`waoss init` creates one)");

  report("ok", "Provider", settings.provider);
  if (settings.model) report("ok", "Model", settings.model);
  else report("fail", "Model", "not set (`waoss use`, --model or WAOSS_MODEL)");

  try {
    resolveEndpoint(settings);
    report("ok", "Endpoint", `${settings.baseUrl} (${settings.api})`);
  } catch (error) {
    report("fail", "Endpoint", toErrorInfo(error).message);
  }
  if (io.env["OPENAI_BASE_URL"] && !io.env["WAOSS_BASE_URL"]) {
    report("warn", "Endpoint", "OPENAI_BASE_URL is ignored. Use WAOSS_BASE_URL.");
  }
  if (settings.apiKey) report("ok", "API key", "set");
  else if (serviceAt(settings.baseUrl)) {
    report("fail", "API key", `${settings.keyVariable} is not set`);
  } else report("ok", "API key", "none (fine for most local servers)");

  const status = await createRegistry(project, flags, io).run(
    { id: "doctor", name: "git_status", arguments: "{}" },
    { signal: AbortSignal.timeout(20_000) },
  );
  if (status.ok) report("ok", "git", "repository found");
  else report("warn", "git", status.error.message);

  if (project.github) {
    const token = io.env["GITHUB_TOKEN"] || io.env["GH_TOKEN"];
    const slug = `${project.github.owner}/${project.github.name}`;
    report(token ? "ok" : "warn", "GitHub", token ? slug : `${slug} (no GITHUB_TOKEN)`);
  }

  const [program] = project.config.testCommand ?? [];
  if (!program) {
    report("warn", "Tests", "no testCommand, so agents cannot run tests");
  } else {
    const found = await findExecutable(program, { cwd: project.workspace.root, env: io.env });
    if (found) report("ok", "Tests", project.config.testCommand!.join(" "));
    else report("warn", "Tests", `cannot find the program ${program}`);
  }

  if (isLite(flags, project.user, io.env)) report("ok", "Lite mode", "on (smaller requests)");
  if (isTermux(io.env)) {
    if (
      project.workspace.root.startsWith("/storage/") ||
      project.workspace.root.startsWith("/sdcard")
    ) {
      report("warn", "Termux", "shared storage cannot run programs. Keep projects under $HOME.");
    }
    if (!io.env["LD_PRELOAD"]) {
      report("warn", "Termux", "termux-exec is not active, so some scripts may not start.");
    }
  }

  if (flags.online) {
    try {
      const models = await listModels(settings);
      report("ok", "Server", `reachable, ${models.length} models`);
      if (settings.model && !models.includes(settings.model)) {
        report("warn", "Model", `${settings.model} is not in the server's list`);
      }
    } catch (error) {
      report("fail", "Server", toErrorInfo(error).message);
    }
  }
  return failed ? 1 : 0;
}
