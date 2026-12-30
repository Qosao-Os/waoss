import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WaossError } from "@waoss/core";
import { findExecutable, runProcess, safeEnv, type ProcessResult } from "./process.js";

export interface ContainerRunOptions {
  image: string;
  workspaceRoot: string;
  workingDirectory: string;
  command: readonly string[];
  env: NodeJS.ProcessEnv;
  passEnv?: readonly string[];
  signal: AbortSignal;
  timeoutMs: number;
  maxOutputBytes: number;
  keep?: "start" | "end";
}

const IMAGE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$/;
const HOST_ONLY_ENV = new Set([
  "PATH",
  "PATHEXT",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "ComSpec",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "COREPACK_HOME",
  "PNPM_HOME",
  "PREFIX",
  "TERMUX_VERSION",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "ANDROID_ROOT",
  "ANDROID_DATA",
]);

/** Run a command with only the project directory mounted into a restricted Docker container. */
export async function runInContainer(options: ContainerRunOptions): Promise<ProcessResult> {
  const {
    image,
    workspaceRoot,
    workingDirectory,
    command,
    env,
    passEnv = [],
    signal,
    timeoutMs,
    maxOutputBytes,
    keep = "end",
  } = options;

  if (!IMAGE_REFERENCE.test(image)) {
    throw new WaossError(
      "invalid_sandbox_image",
      "Use a Docker image name without spaces or options.",
    );
  }
  if (command.length === 0 || !command[0]) {
    throw new WaossError("invalid_command", "The command is empty.");
  }
  if (path.isAbsolute(workingDirectory) || workingDirectory.split(/[\\/]/).includes("..")) {
    throw new WaossError(
      "invalid_working_directory",
      "The container working directory must stay inside the project.",
    );
  }
  if (/[\r\n]/.test(workspaceRoot)) {
    throw new WaossError("invalid_workspace", "The project path cannot contain a newline.");
  }

  const docker = await findExecutable("docker", {
    cwd: workspaceRoot,
    env,
    skipInside: workspaceRoot,
  });
  if (!docker) {
    throw new WaossError(
      "docker_unavailable",
      "Docker was not found on PATH. Install Docker or unset WAOSS_SANDBOX_IMAGE.",
    );
  }

  const processEnv = safeEnv(env, passEnv);
  const containerEnv = Object.keys(processEnv).filter(
    (name) => !HOST_ONLY_ENV.has(name) && name !== "NO_COLOR",
  );
  const relativeDirectory = workingDirectory === "." ? "" : workingDirectory;
  const containerDirectory = path.posix.join(
    "/workspace",
    relativeDirectory.split(/[\\/]/).filter(Boolean).join("/"),
  );
  const args = [
    "run",
    "--rm",
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=128",
    "--memory=1g",
    "--cpus=1",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=256m",
    "--mount",
    `type=bind,${csv(`source=${workspaceRoot}`)},target=/workspace`,
    "--workdir",
    containerDirectory,
    "--env",
    "HOME=/tmp",
    "--env",
    "TMPDIR=/tmp",
    "--env",
    "NO_COLOR=1",
  ];

  for (const name of containerEnv) args.push("--env", name);
  if (typeof process.getuid === "function" && typeof process.getgid === "function") {
    args.push("--user", `${process.getuid()}:${process.getgid()}`);
  }

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "waoss-container-"));
  const cidFile = path.join(tempDirectory, "container-id");
  args.push("--cidfile", cidFile, image, ...command);

  try {
    const result = await runProcess(docker, args, {
      cwd: workspaceRoot,
      env: processEnv,
      signal,
      timeoutMs,
      maxOutputBytes,
      keep,
    });
    if (result.timedOut) await stopContainer(docker, cidFile, workspaceRoot, processEnv);
    return result;
  } catch (error) {
    if (signal.aborted) await stopContainer(docker, cidFile, workspaceRoot, processEnv);
    throw error;
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

function csv(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

async function stopContainer(
  docker: string,
  cidFile: string,
  cwd: string,
  env: Record<string, string>,
): Promise<void> {
  let id: string;
  try {
    id = (await readFile(cidFile, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!/^[a-f0-9]{64}$/i.test(id)) {
    throw new WaossError("container_cleanup_failed", "Docker wrote an invalid container id.");
  }

  const result = await runProcess(docker, ["rm", "--force", id], {
    cwd,
    env,
    timeoutMs: 10_000,
    maxOutputBytes: 2000,
  });
  if (result.exitCode !== 0 && !/no such container/i.test(`${result.stdout}\n${result.stderr}`)) {
    throw new WaossError(
      "container_cleanup_failed",
      `Could not stop the timed-out container: ${(result.stderr || result.stdout).trim()}`,
    );
  }
}
