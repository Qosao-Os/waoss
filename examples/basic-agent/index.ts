// Ask a question about a project. The agent can read it but cannot change it.
//
//   pnpm tsx examples/basic-agent/index.ts "How is this tested?" ../some/project
//
// Needs WAOSS_MODEL, plus OPENAI_API_KEY or WAOSS_BASE_URL.

import { Agent, CODING_INSTRUCTIONS } from "@waoss/agents";
import { printable } from "@waoss/core";
import { createProvider, resolveSettings } from "@waoss/providers";
import { createBuiltinTools, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";

const [question = "What does this project do?", root = "."] = process.argv.slice(2);

const workspace = await Workspace.open({ root });

// There is no `approve` callback here, so tools that write or execute are not offered.
const tools = new ToolRegistry({ workspace }).register(...createBuiltinTools());

const agent = new Agent({
  provider: createProvider(resolveSettings(process.env)),
  tools,
  instructions: CODING_INSTRUCTIONS,
});

const result = await agent.run(question, {
  onEvent(event) {
    if (event.type === "text_delta") process.stdout.write(printable(event.delta));
    if (event.type === "tool_started") console.error(`→ ${event.call.name}`);
  },
});

console.error(`\n${result.status} after ${result.iterations} model calls`);
if (result.error) console.error(result.error.message);
process.exitCode = result.status === "completed" ? 0 : 1;
