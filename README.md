# WAOSS

**The open framework for building intelligent coding agents.**

WAOSS (WAOSS AI Coder Framework Toolkit) is a TypeScript framework for agents that work
on code, plus a small command line tool built on it. The agent reads your project,
searches it, looks at the git diff, edits files and runs your tests. Anything that
changes a file or runs code asks you first.

This is version 0.1, the first of five planned stages. It is useful already, and it is
honest about what is missing: see the [roadmap](#roadmap).

## What you get

- An agent loop with hard limits on model calls, tool calls, time and context size
- OpenAI's Responses API, and any server that speaks Chat Completions
  (Ollama, LM Studio, vLLM and others)
- Tools for reading, writing, listing and searching files, `git status`, `git diff`
  and running your tests
- File access that stays inside the project and never reads `.env` or private keys
- Your own tools and providers, typed with [Zod](https://zod.dev)
- The `waoss` command: one-off tasks, an interactive session, and a `doctor` check

## Install

You need Node.js 20.19 or newer, git 2.26 or newer, and pnpm (`corepack enable` gets it
for you). WAOSS is not on npm yet, so build it from source. Put your clone URL below.

```sh
git clone https://github.com/YOUR-NAME/waoss.git
cd waoss
corepack enable
pnpm install
pnpm build
```

`pnpm waoss` now runs the CLI. Use `-C` to point it at the project you want to work on.

## Quick start

```sh
export WAOSS_MODEL=your-model-id
export OPENAI_API_KEY=your-key

pnpm waoss -C ../my-project doctor --online
pnpm waoss -C ../my-project init
pnpm waoss -C ../my-project run "Find out why the tests fail and fix it"
```

Before it writes a file, you see the change and answer `y` or `n`. Before it runs the
tests, you see the command. `pnpm waoss -C ../my-project agent` keeps the conversation
going instead of stopping after one task.

## Providers

WAOSS reads settings from the environment. It does not load `.env` files by itself.

| Variable         | Meaning                                                      |
| ---------------- | ------------------------------------------------------------ |
| `WAOSS_MODEL`    | Model id. `pnpm waoss models` lists what your server offers. |
| `OPENAI_API_KEY` | Sent to `api.openai.com` and nowhere else.                   |
| `WAOSS_BASE_URL` | Another OpenAI-compatible server.                            |
| `WAOSS_API_KEY`  | Key for that server, if it needs one.                        |
| `WAOSS_API`      | `responses` or `chat-completions`. Usually picked for you.   |

A local model, for example with Ollama:

```sh
export WAOSS_BASE_URL=http://localhost:11434/v1
export WAOSS_MODEL=a-model-you-have-pulled   # it has to support tool calls
```

There are no Anthropic or Gemini adapters yet. More in [docs/providers.md](docs/providers.md).

## Project settings

`waoss init` writes `waoss.config.json`:

```json
{
  "testCommand": ["pnpm", "test"],
  "permissions": { "write": "ask", "execute": "ask" }
}
```

You can also set `model`, `api`, `instructions`, `exclude`, `testEnv` and `limits`.
A project file may take permissions away but never grant them, and it cannot change
where requests are sent. That way a repository you just cloned cannot help itself.

## Using it as a library

```ts
import { Agent, CODING_INSTRUCTIONS } from "@waoss/agents";
import { createProvider, resolveSettings } from "@waoss/providers";
import { createBuiltinTools, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";

const workspace = await Workspace.open({ root: "." });

const agent = new Agent({
  provider: createProvider(resolveSettings(process.env)),
  // With no `approve` callback, tools that write or execute are simply not offered.
  tools: new ToolRegistry({ workspace }).register(...createBuiltinTools()),
  instructions: CODING_INSTRUCTIONS,
});

const result = await agent.run("How is this project tested?");
console.log(result.status, result.output);
```

`run` does not throw when the model or a tool fails. Check `result.status`.
The [examples](examples) folder has four complete programs.

## Writing a tool

```ts
import { defineTool, ToolRegistry } from "@waoss/tools";
import { Workspace } from "@waoss/workspace";
import { z } from "zod";

const countLines = defineTool({
  name: "count_lines",
  description: "Count the lines in a text file.",
  permission: "read",
  input: z.strictObject({ path: z.string() }),
  async handler({ path }, { workspace }) {
    // Reading through the workspace keeps the path inside the project.
    const { content } = await workspace.readFile(path);
    return { lines: content.split("\n").length };
  },
});

const workspace = await Workspace.open({ root: "." });
export const tools = new ToolRegistry({ workspace }).register(countLines);
```

Arguments are validated before your handler sees them. Details in
[docs/tools.md](docs/tools.md).

## Plugins

Not built yet. Until then, a tool or provider is ordinary code that you import and
register yourself, so nothing third-party runs unless you wrote the `import`.

## Security

- Paths are resolved inside the project. `..`, absolute paths and escaping symlinks are refused.
- `.env` files, keys and similar are never read, searched or diffed.
- Reading is allowed. Writing and running tests ask. No terminal means no.
- There is no shell tool. The only commands run are git and your configured test command.

**This is not a sandbox.** Your tests are code, and the agent may have just edited that
code. Use `--allow-execute` only in projects you trust, and use a container or VM when
you do not. Read [docs/security.md](docs/security.md) before relying on any of this, and
[SECURITY.md](SECURITY.md) to report a problem.

## How it is put together

| Package            | Job                                        |
| ------------------ | ------------------------------------------ |
| `@waoss/core`      | Shared types, errors, redaction            |
| `@waoss/workspace` | File access limited to one project         |
| `@waoss/tools`     | Tool registry, permissions, built-in tools |
| `@waoss/providers` | Model adapters                             |
| `@waoss/agents`    | The agent loop                             |
| `@waoss/cli`       | The `waoss` command                        |

See [docs/architecture.md](docs/architecture.md).

## Roadmap

1. **Done:** core, agent loop, providers, tools, workspace, CLI
2. Memory, smarter context handling, model routing, Anthropic and Gemini adapters,
   a permission-controlled terminal tool
3. Multiple agents, plugins, evaluations
4. HTTP API and dashboard
5. Hardening and published packages

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). WAOSS is an independent project. It is not affiliated with or endorsed
by OpenAI, Anthropic, Google or any other model provider.
