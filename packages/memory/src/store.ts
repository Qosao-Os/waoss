import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";

/** Where WAOSS keeps its own data: outside your projects, so a repository cannot plant any. */
export function stateHome(env: NodeJS.ProcessEnv): string {
  const chosen = env["WAOSS_HOME"];
  return chosen ? path.resolve(chosen) : path.join(env["HOME"] || os.homedir(), ".waoss");
}

export function projectStateDir(env: NodeJS.ProcessEnv, root: string): string {
  const hash = createHash("sha256").update(root).digest("hex").slice(0, 12);
  return path.join(stateHome(env), "projects", `${path.basename(root) || "root"}-${hash}`);
}

/** Sorts by creation time, and two made in the same millisecond still differ. */
export function newId(): string {
  return `${Date.now().toString(36).padStart(9, "0")}-${randomBytes(3).toString("hex")}`;
}

/** Missing or damaged files read as undefined. A damaged one is kept aside, not deleted. */
export async function readStored<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    await rename(file, `${file}.damaged`);
    return undefined;
  }
}

/** Writes atomically and readable only by you: history holds copies of your files. */
export async function writeStored(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
  await rename(temporary, file);
}

/** Ids of the stored items in a folder, newest first. */
export async function storedIds(directory: string): Promise<string[]> {
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  return names
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .map((name) => name.slice(0, -".json".length))
    .sort()
    .reverse();
}

export async function prune(directory: string, keep: number): Promise<void> {
  for (const id of (await storedIds(directory)).slice(keep)) {
    await rm(path.join(directory, `${id}.json`), { force: true });
  }
}
