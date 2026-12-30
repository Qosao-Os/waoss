import { WaossError } from "@waoss/core";
import { PROVIDER_KEY_VARIABLES } from "@waoss/tools";
import { WorkspaceError, type Workspace } from "@waoss/workspace";
import { z } from "zod";

export const CONFIG_FILE = "waoss.config.json";

const count = (min: number, max: number) => z.number().int().min(min).max(max);

// The file may come with a repository you just cloned, so it can only take access away.
const restriction = z.enum(["ask", "deny"], {
  error: 'Only "ask" or "deny" work here: a project cannot grant itself access.',
});

const variableName = z
  .string()
  .refine(
    (name) => !PROVIDER_KEY_VARIABLES.includes(name.toUpperCase()),
    "Provider API keys are never passed to tests.",
  );

export const configSchema = z.strictObject({
  model: z.string().min(1).optional(),
  api: z.enum(["responses", "chat-completions"]).optional(),
  instructions: z.string().max(20_000).optional(),
  testCommand: z.array(z.string().min(1)).min(1).optional(),
  testEnv: z.array(variableName).optional(),
  exclude: z.array(z.string().min(1)).optional(),
  /** Run the tests after an agent changes files. On unless set to false. */
  autoTest: z.boolean().optional(),
  /** Have the model review every change before you accept it. */
  review: z.boolean().optional(),
  permissions: z
    .strictObject({
      read: z.enum(["allow", "ask", "deny"]).optional(),
      write: restriction.optional(),
      delete: restriction.optional(),
      command: restriction.optional(),
      execute: restriction.optional(),
      git: restriction.optional(),
      publish: restriction.optional(),
    })
    .optional(),
  limits: z
    .strictObject({
      maxIterations: count(1, 200),
      maxToolCalls: count(0, 500),
      timeoutMs: count(1000, 3_600_000),
      maxContextChars: count(1000, 4_000_000),
      maxToolResultChars: count(500, 200_000),
      maxRetries: count(0, 10),
    })
    .partial()
    .optional(),
});

export type ProjectConfig = z.infer<typeof configSchema>;

/** Reads waoss.config.json. A missing file is fine; a broken one is not. */
export async function loadConfig(
  workspace: Workspace,
): Promise<{ config: ProjectConfig; found: boolean }> {
  const text = await readOptional(workspace, CONFIG_FILE);
  if (text === undefined) return { config: {}, found: false };

  const invalid = (reason: string) => new WaossError("invalid_config", `${CONFIG_FILE}: ${reason}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw invalid("not valid JSON.");
  }
  if (json !== null && typeof json === "object" && "baseUrl" in json) {
    throw invalid(
      "baseUrl is not read from project files, so that a repository cannot redirect your requests. Set WAOSS_BASE_URL or pass --base-url.",
    );
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) throw invalid(`\n${z.prettifyError(parsed.error)}`);
  return { config: parsed.data, found: true };
}

/** A guess at how this project runs its tests, for `waoss init`. */
export async function detectTestCommand(workspace: Workspace): Promise<string[] | undefined> {
  const exists = async (file: string) => (await workspace.resolve(file)).exists;
  const manifest = await readOptional(workspace, "package.json");
  if (manifest !== undefined && hasTestScript(manifest)) {
    if (await exists("pnpm-lock.yaml")) return ["pnpm", "test"];
    if (await exists("yarn.lock")) return ["yarn", "test"];
    return ["npm", "test"];
  }
  if (await exists("go.mod")) return ["go", "test", "./..."];
  if (await exists("Cargo.toml")) return ["cargo", "test"];
  return undefined;
}

function hasTestScript(manifest: string): boolean {
  try {
    const { scripts } = JSON.parse(manifest) as { scripts?: { test?: unknown } };
    // `npm init` writes a test script that only fails.
    return typeof scripts?.test === "string" && !scripts.test.includes("no test specified");
  } catch {
    return false; // A broken package.json is not this command's problem.
  }
}

async function readOptional(workspace: Workspace, file: string): Promise<string | undefined> {
  try {
    return (await workspace.readFile(file)).content;
  } catch (error) {
    if (error instanceof WorkspaceError && error.code === "not_found") return undefined;
    throw error;
  }
}
