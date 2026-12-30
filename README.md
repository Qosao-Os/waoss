# WAOSS

**The open framework for building intelligent coding agents.**

WAOSS (WAOSS AI Coder Framework Toolkit) is a coding agent you run on your own machine,
and the TypeScript framework it is built from. It reads your project, edits files, runs
your tests and reviews what it changed. Anything that changes something asks you first,
and you can take it back afterwards.

This is version 0.2. It is young: see [what is still missing](#what-is-missing).

## What it does

- **Chat about a project.** `waoss agent` answers questions and makes changes, and
  remembers the conversation. `--continue` picks up where you left off.
- **Tests after every change.** Tell it your test command once. If the tests fail, the
  agent gets the output and two chances to fix it.
- **Review before you accept.** Built-in checks look at every change for leaked keys,
  injection, silent errors and similar. `--review` adds a review by the model.
  `waoss review` checks your own uncommitted work.
- **A team, when one agent is not enough.** `waoss team` has a coder, a tester, a
  debugger and a reviewer take turns.
- **Undo.** `waoss undo` puts files back the way they were before the last task.
- **Memory.** Your preferences, the shape of the project and recent tasks.
- **A web dashboard.** `waoss dashboard` gives you chat, diffs, approvals and undo in
  the browser.
- **GitHub.** Read issues, create branches, commit, push and open pull requests.
- **Docs.** `waoss docs` writes a README, an API reference and setup notes.
- **Your choice of model.** OpenAI, OpenRouter, Groq, Ollama, LM Studio or any server
  that speaks Chat Completions.
- **Android.** Runs in Termux, with smaller requests by default.

## Install

You need Node.js 20.19 or newer, git 2.26 or newer, and pnpm (`corepack enable` gets it
for you). WAOSS is not on npm yet, so build it from source.

```sh
git clone https://github.com/Qosao-Os/waoss.git
cd waoss
corepack enable
pnpm install
pnpm build
```

`pnpm waoss` now runs the CLI. The examples below write `waoss` for short. Use `-C` to
point it at the project you want to work on.

On Android, run `sh scripts/termux-setup.sh` inside Termux instead. It also gives you a
`waoss` command. See [docs/termux.md](docs/termux.md).

## Quick start

Pick a model. This is saved for all your projects.

```sh
export GROQ_API_KEY=your-key
waoss use groq your-model-id          # or: openai, openrouter, ollama, lmstudio
```

Then, in a project:

```sh
waoss doctor --online                 # is everything set up?
waoss init                            # tell WAOSS how to run your tests
waoss run "Find out why the tests fail and fix it"
waoss agent                           # keep talking
waoss undo                            # take the last change back
```

Before a file is written you see the diff and answer `y` or `n`. Deleting, running a
command, committing and pushing are each asked about separately.

`waoss models` lists the model ids your provider offers. The model has to support tool
calls.

## Commands

| Command                   | What it does                                   |
| ------------------------- | ---------------------------------------------- |
| `run <task>`              | Do one task and exit                           |
| `agent`                   | Interactive session, `/help` lists what it has |
| `team <task>`             | Coder, tester, debugger and reviewer           |
| `review`                  | Check your uncommitted changes                 |
| `undo`, `changes`         | Take changes back, list them                   |
| `memory`, `sessions`      | What is remembered                             |
| `use <provider> [model]`  | Switch model                                   |
| `issues`, `issue`, `fix`  | GitHub issues                                  |
| `docs`                    | Write documentation                            |
| `dashboard`               | Open the browser interface                     |
| `doctor`, `tools`, `init` | Setup                                          |

Options and exit codes are in [docs/getting-started.md](docs/getting-started.md).

## Permissions

Reading is allowed. Everything else asks, one kind at a time:

| Permission | Covers                         | Skip the question with      |
| ---------- | ------------------------------ | --------------------------- |
| write      | Creating and editing files     | `--allow-write`             |
| delete     | Deleting files                 | `--allow-delete`            |
| execute    | Running your tests             | `--allow-execute`           |
| command    | Running any other program      | `--allow-command <program>` |
| git        | Branches and commits           | `--allow-git`               |
| publish    | Pushing, opening pull requests | cannot be skipped           |

Without a terminal there is nobody to ask, so the answer is no.

A project's `waoss.config.json` may take permissions away but never grant them, and it
cannot choose where requests are sent. That way a repository you just cloned cannot help
itself.

## Security

- Paths are resolved inside the project. `..`, absolute paths and escaping symlinks are refused.
- `.env` files, keys and similar are never read, searched, diffed or committed.
- Commands run without a shell. `sudo` is always refused.
- The dashboard listens on your own machine only and needs a token.

For containerized tests and commands, pull a trusted image and set
`WAOSS_SANDBOX_IMAGE=<image>` or pass `--sandbox-image <image>`. Docker runs it without
network access, with a read-only container filesystem and resource limits. The project
directory is still mounted writable, and files inside it (including excluded secrets)
remain accessible to the command.

**Neither mode is a perfect sandbox.** Without `--sandbox-image`, approved commands run
with your user's host access. Docker containers can have vulnerabilities, and an approved
command can still change any project file. Use a disposable VM for projects you do not
trust. Read
[docs/security.md](docs/security.md) before relying on any of this, and
[SECURITY.md](SECURITY.md) to report a problem.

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
The [examples](examples) folder has four complete programs. Writing your own tool is
covered in [docs/tools.md](docs/tools.md), and your own provider in
[docs/providers.md](docs/providers.md).

## How it is put together

| Package            | Job                                          |
| ------------------ | -------------------------------------------- |
| `@waoss/core`      | Shared types, errors, redaction, diffs       |
| `@waoss/workspace` | File access limited to one project           |
| `@waoss/tools`     | Tool registry, permissions, built-in tools   |
| `@waoss/providers` | Model adapters and provider presets          |
| `@waoss/agents`    | Agent loop, review, test-and-fix, the team   |
| `@waoss/memory`    | Undo history, memory, sessions, project scan |
| `@waoss/server`    | The dashboard                                |
| `@waoss/cli`       | The `waoss` command                          |

See [docs/architecture.md](docs/architecture.md).

## What is missing

- Anthropic and Gemini adapters (their models work through OpenRouter)
- Plugins. A tool is ordinary code that you import and register yourself.
- Packages on npm
- Windows is not tested
- The adapters are tested against a fake server, not against every real provider

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). WAOSS is an independent project. It is not affiliated with or endorsed
by OpenAI, Anthropic, Google or any other model provider.
