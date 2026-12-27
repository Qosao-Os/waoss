// Give an agent a tool of your own.
//
//   pnpm tsx examples/custom-tool/index.ts ../some/project
//
// Needs WAOSS_MODEL, plus OPENAI_API_KEY or WAOSS_BASE_URL.

import { Agent } from "@waoss/agents";
import { printable } from "@waoss/core";
import { createProvider, resolveSettings } from "@waoss/providers";
import { defineTool, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { z } from "zod";

const manifest = z.looseObject({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

const listDependencies = defineTool({
  name: "list_dependencies",
  description: "List the packages a package.json depends on, with their version ranges.",
  // "read" tools run without asking. Anything that changes state should say "write".
  permission: "read",
  input: z.strictObject({
    path: z.string().default("package.json"),
  }),
  output: z.object({ dependencies: z.array(z.string()) }),
  async handler({ path }, { workspace }) {
    // Going through the workspace keeps the path inside the project.
    const file = await workspace.readFile(path);
    const { dependencies, devDependencies } = manifest.parse(JSON.parse(file.content));
    const all = Object.entries({ ...dependencies, ...devDependencies });
    return { dependencies: all.map(([name, range]) => `${name}@${range}`) };
  },
});

const workspace = await Workspace.open({ root: process.argv[2] ?? "." });
const agent = new Agent({
  provider: createProvider(resolveSettings(process.env)),
  tools: new ToolRegistry({ workspace }).register(listDependencies),
});

const result = await agent.run(
  "Which of this project's dependencies are only used in development?",
);
console.log(printable(result.output || (result.error?.message ?? result.status)));
