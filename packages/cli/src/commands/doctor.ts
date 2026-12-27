import { printable, toErrorInfo } from "@waoss/core";
import { isOpenAiUrl, listModels, resolveEndpoint } from "@waoss/providers";
import { findExecutable } from "@waoss/tools";
import { CONFIG_FILE } from "../config.js";
import { line, type CliIO } from "../io.js";
import {
  createRegistry,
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
  try {
    project = await openProject(flags, io);
  } catch (error) {
    report("fail", "Project", toErrorInfo(error).message);
    return 1;
  }
  report("ok", "Project", project.workspace.root);
  if (project.hasConfig) report("ok", "Config", CONFIG_FILE);
  else report("warn", "Config", "none (`waoss init` creates one)");

  const settings = settingsFor(flags, project.config, io.env);
  if (settings.model) report("ok", "Model", settings.model);
  else report("fail", "Model", "not set (--model or WAOSS_MODEL)");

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
  else if (isOpenAiUrl(settings.baseUrl)) {
    report("fail", "API key", `${settings.keyVariable} is not set`);
  } else report("ok", "API key", "none (fine for most local servers)");

  const status = await createRegistry(project, flags, io).run(
    { id: "doctor", name: "git_status", arguments: "{}" },
    { signal: AbortSignal.timeout(20_000) },
  );
  if (status.ok) report("ok", "git", "repository found");
  else report("warn", "git", status.error.message);

  const [program] = project.config.testCommand ?? [];
  if (!program) {
    report("warn", "Tests", "no testCommand, so agents cannot run tests");
  } else {
    const found = await findExecutable(program, { cwd: project.workspace.root, env: io.env });
    if (found) report("ok", "Tests", project.config.testCommand!.join(" "));
    else report("warn", "Tests", `cannot find the program ${program}`);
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
