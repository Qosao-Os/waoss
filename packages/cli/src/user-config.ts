import path from "node:path";
import { WaossError } from "@waoss/core";
import { stateHome, writeStored } from "@waoss/memory";
import { PROVIDER_PRESETS } from "@waoss/providers";
import { readFile } from "node:fs/promises";
import { z } from "zod";

/**
 * Your own settings, in ~/.waoss/config.json. Unlike waoss.config.json this file
 * cannot arrive with a repository, so it may name servers and grant access.
 */
export const userConfigSchema = z.strictObject({
  provider: z.enum(Object.keys(PROVIDER_PRESETS) as [string, ...string[]]).optional(),
  model: z.string().min(1).optional(),
  api: z.enum(["responses", "chat-completions"]).optional(),
  baseUrl: z.string().min(1).optional(),
  /** Programs that may run without asking. */
  allowedCommands: z.array(z.string().min(1)).optional(),
  /** Local Docker image used to isolate test and command processes. */
  sandboxImage: z.string().min(1).optional(),
  lite: z.boolean().optional(),
  autoTest: z.boolean().optional(),
  review: z.boolean().optional(),
});

export type UserConfig = z.infer<typeof userConfigSchema>;

const userConfigFile = (env: NodeJS.ProcessEnv) => path.join(stateHome(env), "config.json");

export async function loadUserConfig(env: NodeJS.ProcessEnv): Promise<UserConfig> {
  const file = userConfigFile(env);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new WaossError("invalid_config", `${file}: not valid JSON.`);
  }
  const parsed = userConfigSchema.safeParse(json);
  if (!parsed.success) {
    throw new WaossError("invalid_config", `${file}:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export async function saveUserConfig(env: NodeJS.ProcessEnv, config: UserConfig): Promise<void> {
  await writeStored(userConfigFile(env), config);
}
