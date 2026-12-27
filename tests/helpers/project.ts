import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const created: string[] = [];

/** A throwaway project directory. Keys are paths relative to it. */
export async function makeProject(files: Record<string, string> = {}) {
  // realpath because on macOS the temp folder sits behind a symlink.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "waoss-")));
  created.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return { root, path: (name: string) => path.join(root, name) };
}

export async function removeProjects(): Promise<void> {
  await Promise.all(created.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

/** Turns a folder into a git repository with everything committed. */
export function gitInit(root: string) {
  // Spelled out so that nothing in your own git config changes how the tests behave.
  const settings = ["user.name=test", "user.email=test@example.com", "commit.gpgsign=false"];
  const git = (...args: string[]) =>
    execFileSync("git", [...settings.flatMap((s) => ["-c", s]), ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "initial");
  return git;
}
