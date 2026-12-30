import { spawn, spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { WaossError } from "@waoss/core";
import { isInside } from "@waoss/workspace";

export interface ProcessOptions {
  cwd: string;
  timeoutMs: number;
  /** The complete environment of the child. Build it with safeEnv(). */
  env: Record<string, string>;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  /** Which part of long output survives. Test failures tend to be at the end. */
  keep?: "start" | "end";
}

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
}

// Variables a child process normally needs. API keys are deliberately not among them.
const PASSED_THROUGH = [
  "PATH",
  "PATHEXT",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TEMP",
  "TMP",
  "CI",
  "NODE_ENV",
  "PNPM_HOME",
  "COREPACK_HOME",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "SystemRoot",
  "ComSpec",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  // Termux needs these to find its own programs and to run "#!/usr/bin/env" scripts.
  "PREFIX",
  "TERMUX_VERSION",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "ANDROID_ROOT",
  "ANDROID_DATA",
];

const TERMUX_ONLY = new Set(["LD_PRELOAD", "LD_LIBRARY_PATH", "PREFIX"]);

/** Never handed to a child process, even when asked for by name. */
export const PROVIDER_KEY_VARIABLES = [
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "WAOSS_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
];

export function isTermux(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env["TERMUX_VERSION"] || env["PREFIX"]?.includes("com.termux"));
}

export function safeEnv(
  source: NodeJS.ProcessEnv,
  extra: readonly string[] = [],
): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: "1" };
  const termux = isTermux(source);
  for (const name of [...PASSED_THROUGH, ...extra]) {
    if (TERMUX_ONLY.has(name) && !termux && !extra.includes(name)) continue;
    const value = source[name];
    if (value !== undefined && !PROVIDER_KEY_VARIABLES.includes(name.toUpperCase())) {
      env[name] = value;
    }
  }
  return env;
}

/**
 * Finds a program on PATH. Relative PATH entries are skipped, so that a project
 * cannot slip in its own "git" by sitting in the current directory.
 */
export async function findExecutable(
  name: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; skipInside?: string },
): Promise<string | undefined> {
  if (name.includes("/") || name.includes("\\")) {
    const candidate = path.resolve(options.cwd, name);
    return (await isExecutable(candidate)) ? candidate : undefined;
  }

  const windows = process.platform === "win32";
  const extensions =
    windows && !path.extname(name) ? (options.env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";") : [""];

  for (const directory of (options.env["PATH"] ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    if (options.skipInside && isInside(options.skipInside, directory)) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Runs one program, without a shell, and kills everything it started when it ends. */
export function runProcess(
  file: string,
  args: readonly string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  const { cwd, env, signal, timeoutMs, maxOutputBytes = 64 * 1024, keep = "end" } = options;

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const child = spawn(file, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so that grandchildren can be killed too.
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    if (child.pid !== undefined) running.add(child.pid);

    const stdout = new Capture(maxOutputBytes, keep);
    const stderr = new Capture(maxOutputBytes, keep);
    child.stdout.on("data", (chunk: Buffer) => stdout.add(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.add(chunk));

    const kill = () => killTree(child.pid);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });

    let lingering: NodeJS.Timeout | undefined;
    // A background process can keep the pipes open after the program itself has gone.
    child.on("exit", () => {
      lingering = setTimeout(() => {
        kill();
        child.stdout.destroy();
        child.stderr.destroy();
      }, 500);
    });

    const cleanUp = () => {
      clearTimeout(timer);
      clearTimeout(lingering);
      signal?.removeEventListener("abort", kill);
      kill();
      if (child.pid !== undefined) running.delete(child.pid);
    };

    child.on("error", (error) => {
      cleanUp();
      reject(new WaossError("spawn_failed", `Could not start ${file}: ${error.message}`));
    });
    child.on("close", (exitCode) => {
      cleanUp();
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      resolve({
        exitCode,
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated: stdout.truncated || stderr.truncated,
        timedOut,
      });
    });
  });
}

const running = new Set<number>();
process.on("exit", () => running.forEach(killTree));

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const taskkill = path.join(
      process.env["SystemRoot"] ?? "C:\\Windows",
      "System32",
      "taskkill.exe",
    );
    spawnSync(taskkill, ["/pid", String(pid), "/t", "/f"]);
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // ESRCH: the group has already exited. macOS reports EPERM for the same thing.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ESRCH" && code !== "EPERM") throw error;
  }
}

class Capture {
  truncated = false;
  private chunks: Buffer[] = [];
  private size = 0;

  constructor(
    private readonly limit: number,
    private readonly keep: "start" | "end",
  ) {}

  add(chunk: Buffer): void {
    if (this.keep === "start") {
      const part = chunk.subarray(0, this.limit - this.size);
      this.truncated ||= part.length < chunk.length;
      this.chunks.push(part);
      this.size += part.length;
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.limit) {
      const first = this.chunks[0]!;
      const excess = Math.min(first.length, this.size - this.limit);
      if (excess === first.length) this.chunks.shift();
      else this.chunks[0] = first.subarray(excess);
      this.size -= excess;
      this.truncated = true;
    }
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
